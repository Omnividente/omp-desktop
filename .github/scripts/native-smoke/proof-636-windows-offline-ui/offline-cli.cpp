// Narrow Windows native smoke CLI double. No delegate, process launch, network,
// real credential/config read, package manager or extension execution.
// All responses are synthetic. Version string is a protocol value only.
#include <filesystem>
#include <chrono>
#include <thread>
#include <string>
#include <fstream>
#include <vector>
#include <initializer_list>
#include <iostream>
#include <cstdlib>
#include <cerrno>
#include <fcntl.h>
#ifdef _WIN32
#include <windows.h>
#include <io.h>
#include <process.h>
#include <sys/stat.h>
#else
#include <unistd.h>
#endif
namespace fs=std::filesystem;
using P=fs::path;
static P var(const char* key){
#ifdef _WIN32
    std::wstring k(key,key+std::char_traits<char>::length(key));
    const auto* v=_wgetenv(k.c_str()); return v ? P(v) : P();
#else
    const auto* v=std::getenv(key); return v ? P(v) : P();
#endif
}
static bool is_under(const P& raw,const P& expected){
    std::error_code ec;
    auto a=fs::canonical(raw,ec);if(ec)return false;
    auto b=fs::canonical(expected,ec);if(ec)return false;
    auto i=a.begin();
    for(auto j=b.begin(); j!=b.end(); ++j,++i)
        if(i==a.end() || *i!=*j) return false;
    return true;
}
static bool record(const P& log, const char* type){
    if(log.empty() || !fs::is_directory(log))return false;
    // Test-only controls affect receipt timing/name, never the CLI result or
    // an executable. The native runner's allowlisted environment omits them.
    const P test=var("WITNESS636_RECEIPT_SELFTEST");
    if(!test.empty()&&test!=P("delay")&&test!=P("collision"))return false;
#ifdef _WIN32
    const auto pid=_getpid();
#else
    const auto pid=getpid();
#endif
    const auto token=test==P("collision")?std::string("999-999"):
        std::to_string(pid)+"-"+std::to_string(std::chrono::steady_clock::now().time_since_epoch().count());
    const auto p=log/("receipt-"+token),temp=log/(".receipt-tmp-"+token);
    const auto release=log.parent_path()/"release-receipt-636";
    std::string bytes(type);bytes+='\n';
#ifdef _WIN32
    int fd=_wopen(temp.c_str(),_O_WRONLY|_O_CREAT|_O_EXCL|_O_BINARY,_S_IREAD|_S_IWRITE);
#else
    int fd=open(temp.c_str(),O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW,0600);
#endif
    if(fd<0)return false; // Never remove a temp we did not create.
    auto cleanup=[&](){
#ifdef _WIN32
        DeleteFileW(temp.c_str());
#else
        unlink(temp.c_str());
#endif
    };
    bool released=true;
    if(test==P("delay")){
        released=false;
        const auto until=std::chrono::steady_clock::now()+std::chrono::seconds(8);
        while(std::chrono::steady_clock::now()<until){
            std::error_code ec;
            if(fs::is_regular_file(fs::symlink_status(release,ec))&&!ec){released=true;break;}
            std::this_thread::sleep_for(std::chrono::milliseconds(15));
        }
    }
#ifdef _WIN32
    const int n=released?_write(fd,bytes.data(),static_cast<unsigned int>(bytes.size())):-1;
    const int closed=_close(fd);
#else
    const auto n=released?write(fd,bytes.data(),bytes.size()):-1;
    const int closed=close(fd);
#endif
    if(n<0||static_cast<size_t>(n)!=bytes.size()||closed!=0){cleanup();return false;}
    // Publish only after the entire LF-terminated receipt is written and
    // closed. Same-directory no-replace operation preserves an old dest.
#ifdef _WIN32
    if(!MoveFileW(temp.c_str(),p.c_str())){cleanup();return false;}
    return true;
#else
    // Hard link is an atomic no-replace publication on the local filesystem;
    // leave the temp only if cleanup itself failed (strict reader refuses).
    if(link(temp.c_str(),p.c_str())!=0){cleanup();return false;}
    return unlink(temp.c_str())==0;
#endif
}
static bool terminal(){
#ifdef _WIN32
    if(_wgetenv(L"TERM_SESSION_ID")!=nullptr)return true;
    // NUL also counts as a character device to _isatty. Only console handles
    // are forbidden here; Desktop's stdin=null and redirected output are valid.
    DWORD mode=0;
    for(auto id:{STD_INPUT_HANDLE,STD_OUTPUT_HANDLE,STD_ERROR_HANDLE}){
        HANDLE h=GetStdHandle(id);
        if(h!=nullptr&&h!=INVALID_HANDLE_VALUE&&GetConsoleMode(h,&mode))return true;
    }
    return false;
#else
    return isatty(0)||isatty(1)||isatty(2)||std::getenv("TERM_SESSION_ID");
#endif
}
// The only optional read is a one-byte marker created by the harness. No
// URL/arg from the request or filesystem can become an executable or lookup.
// Missing marker => deliberately unsupported registry; present marker "1"
// => deterministic offline check. A malicious/invalid marker fails closed.
static int check_mode(const P& root){
    const P marker=root/"allow-skill-check-636";
    std::error_code ec;
    auto st=fs::symlink_status(marker,ec);
    if(ec==std::errc::no_such_file_or_directory||st.type()==fs::file_type::not_found)return 0;
    if(ec||!fs::is_regular_file(st)||fs::is_symlink(st)||fs::file_size(marker,ec)!=1||ec)return -1;
    std::ifstream in(marker,std::ios::binary);char c=0;
    return in.get(c)&&c=='1'&&in.peek()==std::char_traits<char>::eof()?1:-1;
}
static bool same(const std::vector<P>& a,std::initializer_list<const char*> expected){
    if(a.size()!=expected.size())return false;
    size_t i=0; for(auto e:expected)if(a[i++]!=P(e))return false;
    return true;
}
static int run(const std::vector<P>& args){
    const auto root=var("WITNESS636_ROOT"), log=var("WITNESS636_LOG"), agent=var("PI_CODING_AGENT_DIR"),
      data=var("WITNESS636_DATA"), mode=var("WITNESS636_MODE");
    auto deny=[&](){record(log,"deny");return 77;};
    if(root.empty()||data.empty()||agent.empty()||log.empty()||!root.is_absolute()||
       !data.is_absolute()||!agent.is_absolute()||!log.is_absolute()) return 77;
    if(!is_under(log,root)||!is_under(agent,root))return 77;
    if(terminal()||mode!=P("windows-offline")||!var("WITNESS636_REAL_CLI").empty()||
       !(is_under(fs::current_path(),root)||is_under(fs::current_path(),data)))return deny();
    const char* type=nullptr;
    const char* response=nullptr;
    if(same(args,{"--version"})){type="version";response="19.8.14";}
    else if(same(args,{"config","path"})){type="path";}
    else if(same(args,{"plugin","list","--json"})){type="plugins";response="{\"npm\":[],\"marketplace\":[]}";}
    else if(same(args,{"config","list","--json"})){type="config-json";response="{}";}
    else if(same(args,{"config","list"})){type="config-list";response="";}
    else if(same(args,{"models","--json","--kind","all"})){type="models";response="{\"models\":[]}";}
    else if(same(args,{"models","refresh","--json","--kind","all"})){type="models-refresh-controlled";response="{\"models\":[]}";}
    else if(same(args,{"usage","--json"})){type="usage-controlled";response="{\"reports\":[],\"accountsWithoutUsage\":[],\"disabledCredentials\":[]}";}
    // Real OMP 19.8.14 update-cli.ts:2388–2391/2467–2474 throws when the
    // check cannot reach its service. Reproduce the offline failure contract,
    // never claim "Already up to date" or delegate this to an actual CLI.
    else if(same(args,{"update","--check"})){
        if(!record(log,"update-check-controlled-offline"))return 78;
        std::cerr<<"Failed to check for updates: synthetic offline witness\n";
        return 1;
    }
    else if(args.size()==5&&args[0]==P("agents")&&args[1]==P("unpack")&&args[2]==P("--dir")&&args[4]==P("--json")){
        const auto candidate=args[3];
        if(!candidate.is_absolute() || !fs::is_directory(candidate) ||
           fs::canonical(candidate).parent_path()!=fs::canonical(root/"tmp"))return deny();
        const auto name=candidate.filename().u8string();
        if(name.rfind("omp-desktop-agents-",0)!=0 ||
           name.find_first_not_of("0123456789-",19)!=std::string::npos ||
           name.size()<=19)return deny();
        type="agents-controlled";response="{}";
    }
    else if(same(args,{"config","get","skills.registryUrl"})){
        const auto m=check_mode(root);
        if(m<0)return deny();
        type=m?"check-registry-allowed":"check-registry-blocked";
        response=m?"https://skills.omp.sh":"https://unsupported.example.invalid";
    }
    else if(same(args,{"skill","info","@abc/paper","--json"})){
        if(check_mode(root)!=1)return deny();
        type="check-skill";response="{\"distTags\":{\"latest\":\"1.1.0\"}}";
    }
    else return deny();
    if(!record(log,type))return 78;
    if(!response&&same(args,{"config","path"}))std::cout<<agent.u8string()<<'\n';
    else if(response)std::cout<<response<<'\n';
    else return 78;
    return std::cout.good()?0:78;
}
#ifdef _WIN32
int wmain(int argc,wchar_t** argv){
#else
int main(int argc,char** argv){
#endif
    try {std::vector<P> args;for(int i=1;i<argc;++i)args.emplace_back(argv[i]);return run(args);}
    catch(...){return 78;}
}
