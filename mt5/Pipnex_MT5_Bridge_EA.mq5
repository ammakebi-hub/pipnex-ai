//+------------------------------------------------------------------+
//| Pipnex_MT5_Bridge_EA.mq5                                         |
//| Secure command bridge: MT5 terminal <-> Pipnex Supabase           |
//| Commands execute ONLY after user approval in the Pipnex app.     |
//+------------------------------------------------------------------+
#property strict
#property version   "1.00"
#property description "Pipnex MT5 execution bridge. Start on a DEMO account first."

#include <Trade/Trade.mqh>
CTrade trade;

input string BridgeURL = "https://bqzrpsrnbtryjotzqshh.supabase.co/functions/v1/mt5-bridge";
input string BridgeToken = "";             // Paste the one-time token from Pipnex MT5 page
input bool   AllowExecution = false;       // Set true only after demo verification
input double MaxLotsPerTrade = 0.01;       // Hard per-order volume ceiling
input int    MaxDeviationPoints = 30;
input int    PollSeconds = 2;
input int    HeartbeatSeconds = 10;

datetime lastHeartbeat = 0;
bool busy = false;

string JsonString(string source, string key)
{
   string marker = "\"" + key + "\":";
   int p = StringFind(source, marker);
   if(p < 0) return "";
   p += StringLen(marker);
   while(p < StringLen(source) && StringGetCharacter(source,p) <= 32) p++;
   if(p >= StringLen(source) || StringGetCharacter(source,p) != '"') return "";
   p++;
   int e = StringFind(source, "\"", p);
   if(e < 0) return "";
   return StringSubstr(source,p,e-p);
}

double JsonNumber(string source, string key)
{
   string marker = "\"" + key + "\":";
   int p = StringFind(source, marker);
   if(p < 0) return 0;
   p += StringLen(marker);
   while(p < StringLen(source) && StringGetCharacter(source,p) <= 32) p++;
   int e = p;
   while(e < StringLen(source))
   {
      ushort ch = StringGetCharacter(source,e);
      if((ch >= '0' && ch <= '9') || ch == '-' || ch == '+' || ch == '.') e++;
      else break;
   }
   return StringToDouble(StringSubstr(source,p,e-p));
}

bool PostJson(string payload, string &response)
{
   if(StringLen(BridgeToken) < 40) return false;
   string headers = "Content-Type: application/json\r\nAuthorization: Bearer " + BridgeToken + "\r\n";
   char data[], result[];
   StringToCharArray(payload,data,0,WHOLE_ARRAY,CP_UTF8);
   if(ArraySize(data) > 0) ArrayResize(data,ArraySize(data)-1);
   string responseHeaders;
   ResetLastError();
   int code = WebRequest("POST",BridgeURL,headers,10000,data,result,responseHeaders);
   if(code == -1)
   {
      Print("Pipnex WebRequest failed. Add ",BridgeURL," host in MT5 Tools > Options > Expert Advisors. Error ",GetLastError());
      return false;
   }
   response = CharArrayToString(result,0,WHOLE_ARRAY,CP_UTF8);
   if(code < 200 || code >= 300)
   {
      Print("Pipnex bridge HTTP ",code,": ",response);
      return false;
   }
   return true;
}

void SendHeartbeat()
{
   string payload = "{";
   payload += "\"action\":\"heartbeat\",";
   payload += "\"login\":\"" + IntegerToString((long)AccountInfoInteger(ACCOUNT_LOGIN)) + "\",";
   payload += "\"server\":\"" + AccountInfoString(ACCOUNT_SERVER) + "\",";
   payload += "\"company\":\"" + AccountInfoString(ACCOUNT_COMPANY) + "\",";
   payload += "\"currency\":\"" + AccountInfoString(ACCOUNT_CURRENCY) + "\",";
   payload += "\"balance\":" + DoubleToString(AccountInfoDouble(ACCOUNT_BALANCE),2) + ",";
   payload += "\"equity\":" + DoubleToString(AccountInfoDouble(ACCOUNT_EQUITY),2) + ",";
   payload += "\"margin\":" + DoubleToString(AccountInfoDouble(ACCOUNT_MARGIN),2) + ",";
   payload += "\"free_margin\":" + DoubleToString(AccountInfoDouble(ACCOUNT_MARGIN_FREE),2) + ",";
   payload += "\"leverage\":" + IntegerToString((int)AccountInfoInteger(ACCOUNT_LEVERAGE)) + ",";
   payload += "\"terminal_connected\":" + (TerminalInfoInteger(TERMINAL_CONNECTED) ? "true" : "false") + ",";
   payload += "\"algo_trading\":" + (TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) && MQLInfoInteger(MQL_TRADE_ALLOWED) ? "true" : "false") + ",";
   payload += "\"is_demo\":" + (AccountInfoInteger(ACCOUNT_TRADE_MODE) == ACCOUNT_TRADE_MODE_DEMO ? "true" : "false");
   payload += "}";
   string response;
   if(PostJson(payload,response)) Print("Pipnex heartbeat OK: ",AccountInfoString(ACCOUNT_SERVER));
}

void ReportResult(string id, bool success, ulong ticket, uint retcode, string message)
{
   string safeMessage = message;
   StringReplace(safeMessage,"\"","'");
   string payload = "{\"action\":\"report\",\"command_id\":\"" + id + "\",";
   payload += "\"status\":\"" + (success ? "filled" : "failed") + "\",";
   payload += "\"broker_ticket\":\"" + (string)ticket + "\",";
   payload += "\"retcode\":" + IntegerToString((int)retcode) + ",";
   payload += "\"message\":\"" + safeMessage + "\"}";
   string response;
   PostJson(payload,response);
}

void ProcessCommand(string command)
{
   string id = JsonString(command,"id");
   string symbol = JsonString(command,"symbol");
   string side = JsonString(command,"side");
   double volume = JsonNumber(command,"volume");
   double sl = JsonNumber(command,"stop_loss");
   double tp = JsonNumber(command,"take_profit");

   if(id == "" || symbol == "" || (side != "BUY" && side != "SELL"))
   {
      Print("Pipnex: rejected malformed command.");
      return;
   }
   if(!AllowExecution)
   {
      Print("Pipnex command ",id," waiting: AllowExecution=false.");
      return;
   }
   if(!TerminalInfoInteger(TERMINAL_CONNECTED) || !TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) || !MQLInfoInteger(MQL_TRADE_ALLOWED))
   {
      ReportResult(id,false,0,0,"Trading is disabled or terminal is disconnected.");
      return;
   }
   if(volume <= 0 || volume > MaxLotsPerTrade)
   {
      ReportResult(id,false,0,0,"Volume exceeds EA safety limit.");
      return;
   }
   if(sl <= 0 || tp <= 0)
   {
      ReportResult(id,false,0,0,"Both stop loss and take profit are required.");
      return;
   }
   if(!SymbolSelect(symbol,true))
   {
      ReportResult(id,false,0,0,"Broker symbol is unavailable: " + symbol);
      return;
   }
   double minLot = SymbolInfoDouble(symbol,SYMBOL_VOLUME_MIN);
   double maxLot = SymbolInfoDouble(symbol,SYMBOL_VOLUME_MAX);
   double step = SymbolInfoDouble(symbol,SYMBOL_VOLUME_STEP);
   if(volume < minLot || volume > maxLot || step <= 0 || MathAbs(volume/step - MathRound(volume/step)) > 0.000001)
   {
      ReportResult(id,false,0,0,"Volume does not match this broker symbol's min/max/step.");
      return;
   }

   trade.SetDeviationInPoints(MaxDeviationPoints);
   trade.SetTypeFillingBySymbol(symbol);
   bool ok = false;
   if(side == "BUY")
      ok = trade.Buy(volume,symbol,0.0,sl,tp,"Pipnex " + id);
   else
      ok = trade.Sell(volume,symbol,0.0,sl,tp,"Pipnex " + id);

   uint retcode = trade.ResultRetcode();
   string message = trade.ResultRetcodeDescription();
   ulong ticket = trade.ResultOrder();
   if(ok && (retcode == TRADE_RETCODE_DONE || retcode == TRADE_RETCODE_PLACED || retcode == TRADE_RETCODE_DONE_PARTIAL))
      ReportResult(id,true,ticket,retcode,message);
   else
      ReportResult(id,false,ticket,retcode,message);
   Print("Pipnex execution ",id,": ",message," ticket=",ticket);
}

void PollCommands()
{
   if(!AllowExecution) return;
   string response;
   if(!PostJson("{\"action\":\"poll\"}",response)) return;
   int commandsPos = StringFind(response,"\"commands\":[");
   if(commandsPos < 0) return;
   int objectStart = StringFind(response,"{",commandsPos);
   if(objectStart < 0) return;
   int objectEnd = StringFind(response,"}",objectStart);
   if(objectEnd < 0) return;
   string command = StringSubstr(response,objectStart,objectEnd-objectStart+1);
   if(StringFind(command,"\"id\"") >= 0) ProcessCommand(command);
}

int OnInit()
{
   if(StringLen(BridgeToken) < 40)
   {
      Print("Pipnex: enter the bridge token in EA inputs before starting.");
      return INIT_PARAMETERS_INCORRECT;
   }
   EventSetTimer(MathMax(1,PollSeconds));
   Print("Pipnex MT5 Bridge started. Execution is ",AllowExecution ? "ENABLED" : "DISABLED");
   Print("Add the Supabase function host to MT5 WebRequest allowed URLs: ",BridgeURL);
   SendHeartbeat();
   lastHeartbeat = TimeCurrent();
   return INIT_SUCCEEDED;
}

void OnTimer()
{
   if(busy) return;
   busy = true;
   if(TimeCurrent() - lastHeartbeat >= HeartbeatSeconds)
   {
      SendHeartbeat();
      lastHeartbeat = TimeCurrent();
   }
   PollCommands();
   busy = false;
}

void OnDeinit(const int reason)
{
   EventKillTimer();
}
