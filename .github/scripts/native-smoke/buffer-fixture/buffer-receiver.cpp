// Deliberately offline synthetic CLI, one interactive PTY per disposable OS job.
// No process creation, sockets, real CLI, user data or diagnostics containing text.
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <regex>
#include <string>
#include <thread>
#ifdef _WIN32
#include <windows.h>
#include <fcntl.h>
#include <io.h>
#else
#include <cerrno>
#include <fcntl.h>
#include <termios.h>
#include <poll.h>
#include <unistd.h>
#endif
namespace fs = std::filesystem;
using namespace std::chrono_literals;
static std::string env(const char* key) {
#ifdef _WIN32
  const DWORD n=GetEnvironmentVariableA(key,nullptr,0);
  if(!n)return ""; if(n>32768)throw 1;
  std::string value(n,'\0'); const DWORD size=GetEnvironmentVariableA(key,value.data(),n);
  if(!size||size>=n)throw 1; value.resize(size); return value;
#else
  const char* v=std::getenv(key); return v?v:"";
#endif
}
static void need(bool condition) { if (!condition) throw 1; }
static void mark(const fs::path& root, const char* name, const std::string& value) {
  // One writer, single atomic observation (no overwriting).
  auto p = root / name, tmp = p; tmp += ".tmp";
  need(!fs::exists(p) && !fs::exists(tmp));
  { std::ofstream out(tmp, std::ios::binary); out << value; out.close(); need(out.good()); }
  fs::rename(tmp,p);
}
static unsigned drain() {
#ifdef _WIN32
  // Count every pending keyboard record, not lines and not just completed commands.
  // Never read user text into logs. Ignore only non-key console events, e.g. resize.
  HANDLE h = GetStdHandle(STD_INPUT_HANDLE); INPUT_RECORD a[128]; DWORD n = 0, m = 0;
  need(GetNumberOfConsoleInputEvents(h, &n)); unsigned keys=0;
  for (DWORD i=0; i<n;) {
    need(ReadConsoleInputW(h, a, (n-i>128?128:n-i), &m) && m>0);
    for(DWORD j=0;j<m;j++) keys += a[j].EventType==KEY_EVENT;
    i+=m;
  }
  return keys;
#else
  pollfd p{0,POLLIN,0}; int ready=poll(&p,1,0);
  if(ready<0 && errno==EINTR)return 0;
  need(ready>=0 && !(p.revents&(POLLERR|POLLNVAL|POLLHUP))); if(!ready)return 0;
  unsigned char data[256]; ssize_t n=read(0, data, sizeof data);
  if(n<0 && (errno==EAGAIN || errno==EWOULDBLOCK || errno==EINTR)) return 0;
  need(n>0); return static_cast<unsigned>(n);
#endif
}
static void setup() {
#ifdef _WIN32
  DWORD mode=0;
  for (DWORD d : {STD_INPUT_HANDLE,STD_OUTPUT_HANDLE,STD_ERROR_HANDLE}) need(GetConsoleMode(GetStdHandle(d),&mode));
  need(GetConsoleMode(GetStdHandle(STD_INPUT_HANDLE),&mode));
  need(SetConsoleMode(GetStdHandle(STD_INPUT_HANDLE), (mode & ~(ENABLE_ECHO_INPUT|ENABLE_LINE_INPUT|ENABLE_PROCESSED_INPUT)) | ENABLE_VIRTUAL_TERMINAL_INPUT));
  need(GetConsoleMode(GetStdHandle(STD_OUTPUT_HANDLE),&mode));
  need(SetConsoleMode(GetStdHandle(STD_OUTPUT_HANDLE), mode | ENABLE_PROCESSED_OUTPUT | ENABLE_VIRTUAL_TERMINAL_PROCESSING));
  need(_setmode(_fileno(stdout),_O_BINARY)>=0);
#else
  termios t{}; need(isatty(0)&&isatty(1)&&isatty(2)&&tcgetattr(0,&t)==0);
  cfmakeraw(&t); need(tcsetattr(0,TCSANOW,&t)==0);
  // PTY stdin and stdout may share an open-file description. Never set O_NONBLOCK on fd 0.
#endif
}
static void row(unsigned n) {
  // A fixed four-cell yellow start, then 9 two-cell bits, rendered on both WebGL and DOM.
  std::cout << "\033[48;2;240;220;40m    ";
  for(int b=8;b>=0;--b) std::cout << (n&(1u<<b) ? "\033[48;2;25;195;225m  " : "\033[48;2;205;35;65m  ");
  std::cout << "\033[0m ";
  if(n==41) std::cout<<"olderproof";
  else if(n==356) std::cout<<"\033[8mshadesecret\033[28m visibleone";
  else if(n==357) std::cout<<"\033[38;2;39;73;109;48;2;39;73;109mtwinsecret\033[0m visibletwo";
  else std::cout<<"r"<<n;
}
static void go(int argc,char** argv) {
  fs::path root=env("NATIVE_FIXTURE");
  need(root.is_absolute() && fs::is_directory(root) && fs::is_regular_file(root/"fixture-v1") &&
       fs::canonical(root/"agent")==fs::canonical(fs::path(env("PI_CODING_AGENT_DIR"))));
  if(env("TERM_SESSION_ID").empty()){
    if(argc==2 && (std::string(argv[1])=="--version"||std::string(argv[1])=="-v")) { std::cout<<"19.8.13\n"; return; }
    // Same minimal noninteractive metadata contract as the stock native receiver.
    std::cout<<"[]\n"; return;
  }
  need(env("TERM_PROGRAM")=="OMP Desktop" && fs::canonical(fs::current_path())==fs::canonical(root/"workspace"));
  auto id=env("TERM_SESSION_ID"); need(std::regex_match(id,std::regex("terminal-[0-9]+-[0-9]+")));
  auto receipt="interaction-"+id; mark(root,receipt.c_str(),"1");
  need(fs::create_directory(root/"single-pty")); // refuses and records an extra process
  setup(); mark(root,"started",id);
  std::cout<<"\033[2J\033[3J\033[H"; for(unsigned i=1;i<=360;i++){row(i);if(i<360)std::cout<<"\r\n";}
  std::cout.flush(); need(std::cout.good()); mark(root,"ready",id);
  bool changed=false; unsigned inputs=0;
  for(unsigned i=0;i<24000;i++){
    inputs+=drain();
    if(inputs){mark(root,"input-detected","yes");throw 1;}
    if(!changed && fs::exists(root/"request-output")){
      std::cout<<"\r"; row(361); std::cout.flush(); need(std::cout.good()); changed=true; mark(root,"changed",id);
    }
    if(fs::exists(root/"finish")){
      need(changed); for(int j=0;j<20;j++){std::this_thread::sleep_for(10ms);need(drain()==0);}
      mark(root,"finished",id);return;
    }
    std::this_thread::sleep_for(5ms);
  }
  throw 1;
}
int main(int argc,char** argv) { try{go(argc,argv);return 0;} catch(...){return 71;} }
