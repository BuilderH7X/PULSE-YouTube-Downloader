// PULSE — Ultra-Fast Native C++ Win32 + Microsoft Edge WebView2 Shell
// Zero HTTP server, zero .NET CLR, zero console flash, instant startup.

#include <windows.h>
#include <windowsx.h>
#include <dwmapi.h>
#include <objbase.h>
#include <shobjidl.h>
#include <shellapi.h>
#include <shlwapi.h>

#include <atomic>
#include <cstdint>
#include <cstring>
#include <fstream>
#include <functional>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

#include "WebView2.h"

#define IDI_PULSE 101
#define WM_APP_WEBMSG (WM_APP + 1)
#define WM_APP_WVREADY (WM_APP + 2)
#define IDT_SPLASH_TIMEOUT 1001
#define IDT_SPLASH_ANIM 1002

#ifndef DWMWA_USE_IMMERSIVE_DARK_MODE
#define DWMWA_USE_IMMERSIVE_DARK_MODE 20
#endif
#ifndef DWMWA_WINDOW_CORNER_PREFERENCE
#define DWMWA_WINDOW_CORNER_PREFERENCE 33
#endif
#ifndef DWMWCP_ROUND
#define DWMWCP_ROUND 2
#endif

// ============================================================================
// Lightweight COM Callback Wrappers (zero WRL / WIL dependency)
// ============================================================================

template <typename Interface, typename Func, typename... Args>
class SimpleCallback final : public Interface {
public:
    explicit SimpleCallback(Func fn) : m_fn(std::move(fn)) {}

    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void** ppv) override {
        if (!ppv) return E_POINTER;
        if (riid == __uuidof(IUnknown) || riid == __uuidof(Interface)) {
            *ppv = static_cast<Interface*>(this);
            AddRef();
            return S_OK;
        }
        *ppv = nullptr;
        return E_NOINTERFACE;
    }

    ULONG STDMETHODCALLTYPE AddRef() override {
        return ++m_ref;
    }

    ULONG STDMETHODCALLTYPE Release() override {
        ULONG r = --m_ref;
        if (r == 0) delete this;
        return r;
    }

    HRESULT STDMETHODCALLTYPE Invoke(Args... args) override {
        return m_fn(args...);
    }

private:
    std::atomic<ULONG> m_ref{1};
    Func m_fn;
};

template <typename Interface, typename... Args, typename Func>
Interface* MakeCallback(Func&& fn) {
    return new SimpleCallback<Interface, std::decay_t<Func>, Args...>(std::forward<Func>(fn));
}

// ============================================================================
// UTF-8 / UTF-16 & Minimal JSON Helpers
// ============================================================================

static std::wstring Utf8ToWide(const std::string& s) {
    if (s.empty()) return {};
    int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0);
    if (n <= 0) return {};
    std::wstring out(n, L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), out.data(), n);
    return out;
}

static std::string WideToUtf8(const std::wstring& w) {
    if (w.empty()) return {};
    int n = WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), nullptr, 0, nullptr, nullptr);
    if (n <= 0) return {};
    std::string out(n, '\0');
    WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), out.data(), n, nullptr, nullptr);
    return out;
}

static std::string JsonEscape(const std::string& in) {
    std::string out;
    out.reserve(in.size() + 8);
    for (unsigned char c : in) {
        switch (c) {
            case '"':  out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\b': out += "\\b"; break;
            case '\f': out += "\\f"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if (c < 0x20) {
                    char buf[8];
                    snprintf(buf, sizeof(buf), "\\u%04x", c);
                    out += buf;
                } else {
                    out.push_back((char)c);
                }
        }
    }
    return out;
}

static void AppendUtf8(std::string& out, uint32_t cp) {
    if (cp <= 0x7F) {
        out.push_back((char)cp);
    } else if (cp <= 0x7FF) {
        out.push_back((char)(0xC0 | (cp >> 6)));
        out.push_back((char)(0x80 | (cp & 0x3F)));
    } else if (cp <= 0xFFFF) {
        out.push_back((char)(0xE0 | (cp >> 12)));
        out.push_back((char)(0x80 | ((cp >> 6) & 0x3F)));
        out.push_back((char)(0x80 | (cp & 0x3F)));
    } else if (cp <= 0x10FFFF) {
        out.push_back((char)(0xF0 | (cp >> 18)));
        out.push_back((char)(0x80 | ((cp >> 12) & 0x3F)));
        out.push_back((char)(0x80 | ((cp >> 6) & 0x3F)));
        out.push_back((char)(0x80 | (cp & 0x3F)));
    }
}

static std::string JsonGetString(const std::string& json, const char* key) {
    std::string needle = std::string("\"") + key + "\"";
    size_t pos = json.find(needle);
    if (pos == std::string::npos) return {};
    pos = json.find(':', pos + needle.size());
    if (pos == std::string::npos) return {};
    pos++;
    while (pos < json.size() && (json[pos] == ' ' || json[pos] == '\t' || json[pos] == '\n' || json[pos] == '\r')) pos++;
    if (pos >= json.size() || json[pos] != '"') return {};
    pos++;

    std::string out;
    while (pos < json.size()) {
        char c = json[pos++];
        if (c == '"') break;
        if (c == '\\' && pos < json.size()) {
            char e = json[pos++];
            switch (e) {
                case '"':  out.push_back('"'); break;
                case '\\': out.push_back('\\'); break;
                case '/':  out.push_back('/'); break;
                case 'b':  out.push_back('\b'); break;
                case 'f':  out.push_back('\f'); break;
                case 'n':  out.push_back('\n'); break;
                case 'r':  out.push_back('\r'); break;
                case 't':  out.push_back('\t'); break;
                case 'u':
                    if (pos + 4 <= json.size()) {
                        uint32_t cp = (uint32_t)strtoul(json.substr(pos, 4).c_str(), nullptr, 16);
                        pos += 4;
                        AppendUtf8(out, cp);
                    }
                    break;
                default: out.push_back(e); break;
            }
        } else {
            out.push_back(c);
        }
    }
    return out;
}

static std::string JsonGetId(const std::string& json) {
    std::string needle = "\"id\"";
    size_t pos = json.find(needle);
    if (pos == std::string::npos) return {};
    pos = json.find(':', pos + needle.size());
    if (pos == std::string::npos) return {};
    pos++;
    while (pos < json.size() && (json[pos] == ' ' || json[pos] == '\t')) pos++;
    size_t start = pos;
    while (pos < json.size() && json[pos] != ',' && json[pos] != '}' && json[pos] != ' ' && json[pos] != '\n' && json[pos] != '\r') pos++;
    return json.substr(start, pos - start);
}

static std::string ReadFileUtf8(const std::wstring& path) {
    std::ifstream f(path, std::ios::binary);
    if (!f) return {};
    std::ostringstream ss;
    ss << f.rdbuf();
    return ss.str();
}

static std::wstring GetExeDir() {
    wchar_t buf[MAX_PATH * 2];
    DWORD len = GetModuleFileNameW(nullptr, buf, (DWORD)std::size(buf));
    std::wstring path(buf, len);
    size_t slash = path.find_last_of(L"\\/");
    return slash == std::wstring::npos ? path : path.substr(0, slash);
}

static bool PathExistsW(const std::wstring& p) {
    DWORD attr = GetFileAttributesW(p.c_str());
    return attr != INVALID_FILE_ATTRIBUTES;
}

// ============================================================================
// Global App State
// ============================================================================

struct AppState {
    HWND hwnd = nullptr;
    ICoreWebView2Controller* controller = nullptr;
    ICoreWebView2* webview = nullptr;
    HICON hSplashIcon = nullptr;
    bool webviewRevealed = false;
    int splashTick = 0;

    std::wstring baseDir;
    std::wstring uiDir;
    std::wstring dataDir;
    std::wstring wvDataDir;

    // Background Python worker process (warmed asynchronously after window shows)
    HANDLE job = nullptr;
    HANDLE workerProc = nullptr;
    HANDLE pipeWrite = nullptr;
    HANDLE pipeRead = nullptr;
    std::mutex pipeMutex;
    std::atomic<bool> workerReady{false};
    std::atomic<bool> shuttingDown{false};
    std::vector<std::string> pendingWorkerLines;
    std::thread readerThread;
    std::thread starterThread;
};

static AppState g_app;

static void PostToWebView(const std::string& jsonUtf8) {
    if (!g_app.hwnd || g_app.shuttingDown) return;
    auto* copy = new std::string(jsonUtf8);
    if (!PostMessageW(g_app.hwnd, WM_APP_WEBMSG, 0, reinterpret_cast<LPARAM>(copy))) {
        delete copy;
    }
}

static void SendLineToWorkerRaw(const std::string& line) {
    if (!g_app.pipeWrite) return;
    std::string data = line;
    if (data.empty() || data.back() != '\n') data.push_back('\n');
    DWORD written = 0;
    WriteFile(g_app.pipeWrite, data.data(), (DWORD)data.size(), &written, nullptr);
}

static void SendToWorker(const std::string& jsonLine) {
    std::lock_guard<std::mutex> lock(g_app.pipeMutex);
    if (g_app.workerReady && g_app.pipeWrite) {
        SendLineToWorkerRaw(jsonLine);
    } else {
        g_app.pendingWorkerLines.push_back(jsonLine);
    }
}

static void LogBoot(const std::string& line);

static void StartWorkerAsync() {
    g_app.starterThread = std::thread([]() {
        // Prefer standalone engine_worker.exe for portable builds; fall back to venv Python in dev mode
        std::wstring workerExe = g_app.baseDir + L"\\engine_worker.exe";
        std::wstring cmdLine;
        if (PathExistsW(workerExe)) {
            cmdLine = L"\"" + workerExe + L"\"";
            LogBoot("worker_mode=standalone_exe");
        } else {
            std::wstring pythonExe = g_app.baseDir + L"\\.venv\\Scripts\\python.exe";
            if (!PathExistsW(pythonExe)) pythonExe = L"python.exe";
            std::wstring workerPy = g_app.baseDir + L"\\engine_worker.py";
            if (!PathExistsW(workerPy)) {
                LogBoot("worker_missing");
                return;
            }
            cmdLine = L"\"" + pythonExe + L"\" -u \"" + workerPy + L"\"";
            LogBoot("worker_mode=python_script");
        }

        // Job object ensures zero orphaned python processes on exit
        g_app.job = CreateJobObjectW(nullptr, nullptr);
        if (g_app.job) {
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION jeli{};
            jeli.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            SetInformationJobObject(g_app.job, JobObjectExtendedLimitInformation, &jeli, sizeof(jeli));
        }

        SECURITY_ATTRIBUTES sa{sizeof(sa), nullptr, TRUE};
        HANDLE childStdinRd = nullptr, childStdinWr = nullptr;
        HANDLE childStdoutRd = nullptr, childStdoutWr = nullptr;
        if (!CreatePipe(&childStdinRd, &childStdinWr, &sa, 0)) return;
        SetHandleInformation(childStdinWr, HANDLE_FLAG_INHERIT, 0);
        if (!CreatePipe(&childStdoutRd, &childStdoutWr, &sa, 0)) {
            CloseHandle(childStdinRd);
            CloseHandle(childStdinWr);
            return;
        }
        SetHandleInformation(childStdoutRd, HANDLE_FLAG_INHERIT, 0);

        STARTUPINFOW si{};
        si.cb = sizeof(si);
        si.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW;
        si.wShowWindow = SW_HIDE;
        si.hStdInput = childStdinRd;
        si.hStdOutput = childStdoutWr;
        si.hStdError = childStdoutWr;

        std::vector<wchar_t> cmdBuf(cmdLine.begin(), cmdLine.end());
        cmdBuf.push_back(L'\0');

        PROCESS_INFORMATION pi{};
        BOOL ok = CreateProcessW(
            nullptr,
            cmdBuf.data(),
            nullptr,
            nullptr,
            TRUE,
            CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS,
            nullptr,
            g_app.baseDir.c_str(),
            &si,
            &pi
        );

        CloseHandle(childStdinRd);
        CloseHandle(childStdoutWr);

        if (!ok) {
            CloseHandle(childStdinWr);
            CloseHandle(childStdoutRd);
            return;
        }

        if (g_app.job) AssignProcessToJobObject(g_app.job, pi.hProcess);
        CloseHandle(pi.hThread);

        {
            std::lock_guard<std::mutex> lock(g_app.pipeMutex);
            g_app.workerProc = pi.hProcess;
            g_app.pipeWrite = childStdinWr;
            g_app.pipeRead = childStdoutRd;
        }

        // Reader thread streams JSON-lines straight back to WebView2
        g_app.readerThread = std::thread([]() {
            char buf[8192];
            std::string pending;
            DWORD bytesRead = 0;
            while (!g_app.shuttingDown) {
                HANDLE rd = g_app.pipeRead;
                if (!rd) break;
                if (!ReadFile(rd, buf, sizeof(buf), &bytesRead, nullptr) || bytesRead == 0) {
                    break;
                }
                pending.append(buf, bytesRead);
                size_t nl = 0;
                while ((nl = pending.find('\n')) != std::string::npos) {
                    std::string line = pending.substr(0, nl);
                    pending.erase(0, nl + 1);
                    if (!line.empty() && line.back() == '\r') line.pop_back();
                    if (line.empty()) continue;

                    if (line.find("\"type\": \"ready\"") != std::string::npos ||
                        line.find("\"type\":\"ready\"") != std::string::npos) {
                        std::lock_guard<std::mutex> lock(g_app.pipeMutex);
                        g_app.workerReady = true;
                        for (const auto& qline : g_app.pendingWorkerLines) {
                            SendLineToWorkerRaw(qline);
                        }
                        g_app.pendingWorkerLines.clear();
                        PostToWebView("{\"type\":\"worker_ready\"}");
                        continue;
                    }
                    if (line[0] == '{') {
                        PostToWebView(line);
                    }
                }
            }
        });
    });
}

static void StopWorker() {
    g_app.shuttingDown = true;
    {
        std::lock_guard<std::mutex> lock(g_app.pipeMutex);
        if (g_app.pipeWrite) {
            SendLineToWorkerRaw("{\"cmd\":\"quit\"}");
            CloseHandle(g_app.pipeWrite);
            g_app.pipeWrite = nullptr;
        }
    }
    if (g_app.starterThread.joinable()) g_app.starterThread.join();
    if (g_app.pipeRead) {
        CancelIoEx(g_app.pipeRead, nullptr);
        CloseHandle(g_app.pipeRead);
        g_app.pipeRead = nullptr;
    }
    if (g_app.readerThread.joinable()) g_app.readerThread.join();
    if (g_app.workerProc) {
        WaitForSingleObject(g_app.workerProc, 400);
        CloseHandle(g_app.workerProc);
        g_app.workerProc = nullptr;
    }
    if (g_app.job) {
        CloseHandle(g_app.job);
        g_app.job = nullptr;
    }
}

// ============================================================================
// Native OS Actions (Instant, Zero Subprocess)
// ============================================================================

static std::string ReadClipboardTextUtf8(HWND hwnd) {
    std::string result;
    if (!OpenClipboard(hwnd)) return result;
    HANDLE hData = GetClipboardData(CF_UNICODETEXT);
    if (hData) {
        const wchar_t* text = static_cast<const wchar_t*>(GlobalLock(hData));
        if (text) {
            result = WideToUtf8(text);
            GlobalUnlock(hData);
        }
    }
    CloseClipboard();
    return result;
}

static std::wstring PickFolderNative(HWND hwnd, const std::wstring& initialDir) {
    std::wstring chosen;
    IFileOpenDialog* pDialog = nullptr;
    if (SUCCEEDED(CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&pDialog)))) {
        DWORD opts = 0;
        if (SUCCEEDED(pDialog->GetOptions(&opts))) {
            pDialog->SetOptions(opts | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST);
        }
        pDialog->SetTitle(L"Choose download folder for PULSE");
        if (!initialDir.empty() && PathExistsW(initialDir)) {
            IShellItem* initItem = nullptr;
            if (SUCCEEDED(SHCreateItemFromParsingName(initialDir.c_str(), nullptr, IID_PPV_ARGS(&initItem)))) {
                pDialog->SetFolder(initItem);
                initItem->Release();
            }
        }
        if (SUCCEEDED(pDialog->Show(hwnd))) {
            IShellItem* pItem = nullptr;
            if (SUCCEEDED(pDialog->GetResult(&pItem))) {
                PWSTR pszPath = nullptr;
                if (SUCCEEDED(pItem->GetDisplayName(SIGDN_FILESYSPATH, &pszPath))) {
                    chosen = pszPath;
                    CoTaskMemFree(pszPath);
                }
                pItem->Release();
            }
        }
        pDialog->Release();
    }
    return chosen;
}

static void HandleOpenFile(const std::wstring& path) {
    if (path.empty() || !PathExistsW(path)) return;
    ShellExecuteW(g_app.hwnd, L"open", path.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
}

static void HandleOpenFolder(const std::wstring& path) {
    if (path.empty()) return;
    CreateDirectoryW(path.c_str(), nullptr);
    ShellExecuteW(g_app.hwnd, L"open", path.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
}

static void HandleRevealFile(const std::wstring& path) {
    if (path.empty()) return;
    if (PathExistsW(path)) {
        std::wstring arg = L"/select,\"" + path + L"\"";
        ShellExecuteW(g_app.hwnd, L"open", L"explorer.exe", arg.c_str(), nullptr, SW_SHOWNORMAL);
    } else {
        size_t slash = path.find_last_of(L"\\/");
        if (slash != std::wstring::npos) {
            HandleOpenFolder(path.substr(0, slash));
        }
    }
}

// ============================================================================
// WebMessage Router
// ============================================================================

static void ResizeWebView();

// Minimal startup diagnostic log (overwritten each launch)
static void LogBoot(const std::string& line) {
    if (g_app.dataDir.empty()) return;
    std::ofstream f(g_app.dataDir + L"\\startup.log", std::ios::app);
    if (f) {
        f << GetTickCount64() << " " << line << "\n";
    }
}

static void RevealWebView() {
    if (g_app.webviewRevealed || !g_app.controller) return;
    g_app.webviewRevealed = true;
    KillTimer(g_app.hwnd, IDT_SPLASH_TIMEOUT);
    KillTimer(g_app.hwnd, IDT_SPLASH_ANIM);
    ResizeWebView();
    g_app.controller->put_IsVisible(TRUE);
    LogBoot("webview_revealed");
}

static void HandleWebMessage(const std::string& msg) {
    std::string cmd = JsonGetString(msg, "cmd");
    std::string id = JsonGetId(msg);

    // Reveal WebView2 seamlessly only after first painted frame (zero grey screen!)
    if (cmd == "ui_ready") {
        LogBoot("ui_ready_msg");
        RevealWebView();
        return;
    }

    // Instant native window controls
    if (cmd == "win_minimize") {
        ShowWindow(g_app.hwnd, SW_MINIMIZE);
        return;
    }
    if (cmd == "win_toggle_maximize") {
        if (IsZoomed(g_app.hwnd)) ShowWindow(g_app.hwnd, SW_RESTORE);
        else ShowWindow(g_app.hwnd, SW_MAXIMIZE);
        return;
    }
    if (cmd == "win_close") {
        PostMessageW(g_app.hwnd, WM_CLOSE, 0, 0);
        return;
    }
    if (cmd == "win_drag") {
        ReleaseCapture();
        SendMessageW(g_app.hwnd, WM_NCLBUTTONDOWN, HTCAPTION, 0);
        return;
    }

    // Instant native OS bridges
    if (cmd == "read_clipboard") {
        std::string txt = ReadClipboardTextUtf8(g_app.hwnd);
        PostToWebView("{\"type\":\"response\",\"id\":" + id + ",\"ok\":true,\"data\":{\"text\":\"" + JsonEscape(txt) + "\"}}");
        return;
    }
    if (cmd == "open_file") {
        HandleOpenFile(Utf8ToWide(JsonGetString(msg, "path")));
        PostToWebView("{\"type\":\"response\",\"id\":" + id + ",\"ok\":true,\"data\":{\"ok\":true}}");
        return;
    }
    if (cmd == "reveal_file") {
        HandleRevealFile(Utf8ToWide(JsonGetString(msg, "path")));
        PostToWebView("{\"type\":\"response\",\"id\":" + id + ",\"ok\":true,\"data\":{\"ok\":true}}");
        return;
    }
    if (cmd == "open_folder") {
        HandleOpenFolder(Utf8ToWide(JsonGetString(msg, "path")));
        PostToWebView("{\"type\":\"response\",\"id\":" + id + ",\"ok\":true,\"data\":{\"ok\":true}}");
        return;
    }
    if (cmd == "pick_folder") {
        std::wstring initDir = Utf8ToWide(JsonGetString(msg, "initial_dir"));
        std::wstring chosen = PickFolderNative(g_app.hwnd, initDir);
        if (chosen.empty()) {
            PostToWebView("{\"type\":\"response\",\"id\":" + id + ",\"ok\":true,\"data\":{\"chosen\":null}}");
        } else {
            std::string chosenUtf8 = WideToUtf8(chosen);
            std::string escaped = JsonEscape(chosenUtf8);
            // Update worker settings too
            SendToWorker("{\"id\":0,\"cmd\":\"settings_set\",\"updates\":{\"download_dir\":\"" + escaped + "\"}}");
            PostToWebView("{\"type\":\"response\",\"id\":" + id + ",\"ok\":true,\"data\":{\"chosen\":\"" + escaped + "\"}}");
        }
        return;
    }

    // Fast disk cache reads so UI shows saved folder & history on frame 1
    if (cmd == "settings_fast") {
        std::string raw = ReadFileUtf8(g_app.dataDir + L"\\settings.json");
        if (raw.empty()) {
            wchar_t home[MAX_PATH];
            DWORD len = GetEnvironmentVariableW(L"USERPROFILE", home, MAX_PATH);
            std::wstring defDir = (len > 0 ? std::wstring(home, len) : L"C:\\") + L"\\Downloads\\PULSE";
            raw = "{\"download_dir\":\"" + JsonEscape(WideToUtf8(defDir)) + "\",\"sound_enabled\":true,\"embed_metadata\":true}";
        }
        PostToWebView("{\"type\":\"response\",\"id\":" + id + ",\"ok\":true,\"data\":" + raw + "}");
        return;
    }
    if (cmd == "history_fast") {
        std::string raw = ReadFileUtf8(g_app.dataDir + L"\\history.json");
        if (raw.empty()) raw = "[]";
        PostToWebView("{\"type\":\"response\",\"id\":" + id + ",\"ok\":true,\"data\":{\"items\":" + raw + "}}");
        return;
    }

    // Everything else goes straight to the warm Python worker over anonymous pipes
    SendToWorker(msg);
}

// ============================================================================
// WebView2 Initialization
// ============================================================================

static void ResizeWebView() {
    if (!g_app.controller) return;
    RECT rc{};
    GetClientRect(g_app.hwnd, &rc);
    g_app.controller->put_Bounds(rc);
}

static void InitWebView2() {
    CreateDirectoryW(g_app.wvDataDir.c_str(), nullptr);
    LogBoot("init_wv2_start");

    // Official, zero-COM-risk way to enable seamless soundtrack autoplay in WebView2
    SetEnvironmentVariableW(
        L"WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
        L"--autoplay-policy=no-user-gesture-required"
    );

    auto envHandler = MakeCallback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler, HRESULT, ICoreWebView2Environment*>(
        [](HRESULT result, ICoreWebView2Environment* env) -> HRESULT {
            char buf[64];
            snprintf(buf, sizeof(buf), "env_completed hr=0x%08lx", (unsigned long)result);
            LogBoot(buf);
            if (FAILED(result) || !env) {
                KillTimer(g_app.hwnd, IDT_SPLASH_ANIM);
                return result;
            }

            auto ctrlHandler = MakeCallback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler, HRESULT, ICoreWebView2Controller*>(
                [](HRESULT res, ICoreWebView2Controller* controller) -> HRESULT {
                    char buf2[64];
                    snprintf(buf2, sizeof(buf2), "ctrl_completed hr=0x%08lx", (unsigned long)res);
                    LogBoot(buf2);
                    if (FAILED(res) || !controller) {
                        KillTimer(g_app.hwnd, IDT_SPLASH_ANIM);
                        return res;
                    }
                    g_app.controller = controller;
                    g_app.controller->AddRef();

                    // Paint dark obsidian background immediately — ZERO white/grey flash
                    ICoreWebView2Controller2* ctrl2 = nullptr;
                    if (SUCCEEDED(g_app.controller->QueryInterface(IID_PPV_ARGS(&ctrl2)))) {
                        COREWEBVIEW2_COLOR bg{255, 5, 6, 12};
                        ctrl2->put_DefaultBackgroundColor(bg);
                        ctrl2->Release();
                    }

                    g_app.controller->get_CoreWebView2(&g_app.webview);
                    if (!g_app.webview) return E_FAIL;

                    // Configure clean, fast desktop settings
                    ICoreWebView2Settings* settings = nullptr;
                    if (SUCCEEDED(g_app.webview->get_Settings(&settings))) {
                        settings->put_AreDefaultContextMenusEnabled(FALSE);
                        settings->put_IsStatusBarEnabled(FALSE);
                        settings->put_IsZoomControlEnabled(FALSE);
                        settings->put_AreDevToolsEnabled(FALSE);
                        settings->Release();
                    }

                    // Map https://pulse.local -> local ui/ folder (NO HTTP server needed!)
                    ICoreWebView2_3* wv3 = nullptr;
                    if (SUCCEEDED(g_app.webview->QueryInterface(IID_PPV_ARGS(&wv3)))) {
                        wv3->SetVirtualHostNameToFolderMapping(
                            L"pulse.local",
                            g_app.uiDir.c_str(),
                            COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_ALLOW
                        );
                        wv3->Release();
                    }

                    // Receive messages from JS
                    EventRegistrationToken tok{};
                    auto msgHandler = MakeCallback<ICoreWebView2WebMessageReceivedEventHandler, ICoreWebView2*, ICoreWebView2WebMessageReceivedEventArgs*>(
                        [](ICoreWebView2*, ICoreWebView2WebMessageReceivedEventArgs* args) -> HRESULT {
                            LPWSTR raw = nullptr;
                            if (SUCCEEDED(args->get_WebMessageAsJson(&raw)) && raw) {
                                HandleWebMessage(WideToUtf8(raw));
                                CoTaskMemFree(raw);
                            }
                            return S_OK;
                        }
                    );
                    g_app.webview->add_WebMessageReceived(msgHandler, &tok);
                    msgHandler->Release();

                    // Backup reveal hook on NavigationCompleted so splash can NEVER get stuck
                    EventRegistrationToken navTok{};
                    auto navHandler = MakeCallback<ICoreWebView2NavigationCompletedEventHandler, ICoreWebView2*, ICoreWebView2NavigationCompletedEventArgs*>(
                        [](ICoreWebView2*, ICoreWebView2NavigationCompletedEventArgs* args) -> HRESULT {
                            BOOL ok = FALSE;
                            if (args) args->get_IsSuccess(&ok);
                            LogBoot(ok ? "nav_completed_ok" : "nav_completed_err");
                            RevealWebView();
                            return S_OK;
                        }
                    );
                    g_app.webview->add_NavigationCompleted(navHandler, &navTok);
                    navHandler->Release();

                    ResizeWebView();
                    // Keep WebView2 hidden behind our native obsidian splash until ui_ready or nav_completed
                    g_app.controller->put_IsVisible(FALSE);
                    SetTimer(g_app.hwnd, IDT_SPLASH_TIMEOUT, 2500, nullptr);
                    g_app.webview->Navigate(L"https://pulse.local/index.html");

                    // Now warm up Python yt-dlp worker quietly in the background
                    StartWorkerAsync();
                    return S_OK;
                }
            );

            HRESULT hrCtrl = env->CreateCoreWebView2Controller(g_app.hwnd, ctrlHandler);
            char bufC[64];
            snprintf(bufC, sizeof(bufC), "create_ctrl_call hr=0x%08lx", (unsigned long)hrCtrl);
            LogBoot(bufC);
            ctrlHandler->Release();
            return S_OK;
        }
    );

    HRESULT hrEnv = CreateCoreWebView2EnvironmentWithOptions(nullptr, g_app.wvDataDir.c_str(), nullptr, envHandler);
    char bufE[64];
    snprintf(bufE, sizeof(bufE), "create_env_call hr=0x%08lx", (unsigned long)hrEnv);
    LogBoot(bufE);
    envHandler->Release();
}

// ============================================================================
// Win32 Window Procedure (Frameless, Rounded, Resizable, Zero-Flicker)
// ============================================================================

static LRESULT CALLBACK WndProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
    switch (msg) {
        case WM_NCCALCSIZE:
            if (wParam == TRUE) {
                if (IsZoomed(hwnd)) {
                    // Prevent maximized frameless window from spilling under taskbar
                    auto* params = reinterpret_cast<NCCALCSIZE_PARAMS*>(lParam);
                    HMONITOR mon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
                    MONITORINFO mi{sizeof(mi)};
                    if (GetMonitorInfoW(mon, &mi)) {
                        params->rgrc[0] = mi.rcWork;
                    }
                }
                return 0;
            }
            break;

        case WM_NCHITTEST: {
            LRESULT hit = DefWindowProcW(hwnd, msg, wParam, lParam);
            if (hit == HTCLIENT && !IsZoomed(hwnd)) {
                POINT pt{GET_X_LPARAM(lParam), GET_Y_LPARAM(lParam)};
                ScreenToClient(hwnd, &pt);
                RECT rc{};
                GetClientRect(hwnd, &rc);
                const int b = 6;
                bool left = pt.x < b;
                bool right = pt.x >= rc.right - b;
                bool top = pt.y < b;
                bool bottom = pt.y >= rc.bottom - b;
                if (top && left) return HTTOPLEFT;
                if (top && right) return HTTOPRIGHT;
                if (bottom && left) return HTBOTTOMLEFT;
                if (bottom && right) return HTBOTTOMRIGHT;
                if (left) return HTLEFT;
                if (right) return HTRIGHT;
                if (top) return HTTOP;
                if (bottom) return HTBOTTOM;
            }
            return hit;
        }

        case WM_GETMINMAXINFO: {
            auto* mmi = reinterpret_cast<MINMAXINFO*>(lParam);
            UINT dpi = GetDpiForWindow(hwnd);
            float scale = dpi ? (dpi / 96.0f) : 1.0f;
            mmi->ptMinTrackSize.x = (LONG)(760 * scale);
            mmi->ptMinTrackSize.y = (LONG)(620 * scale);
            return 0;
        }

        case WM_ERASEBKGND:
            return 1; // Prevent white/grey erase flicker

        case WM_TIMER:
            if (wParam == IDT_SPLASH_TIMEOUT) {
                RevealWebView();
                return 0;
            }
            if (wParam == IDT_SPLASH_ANIM && !g_app.webviewRevealed) {
                g_app.splashTick++;
                InvalidateRect(hwnd, nullptr, FALSE);
                return 0;
            }
            break;

        case WM_PAINT: {
            PAINTSTRUCT ps{};
            HDC hdc = BeginPaint(hwnd, &ps);
            RECT rc{};
            GetClientRect(hwnd, &rc);
            int w = rc.right - rc.left;
            int h = rc.bottom - rc.top;

            if (w > 0 && h > 0) {
                // Double-buffered native obsidian splash screen (zero grey flash!)
                HDC memDC = CreateCompatibleDC(hdc);
                HBITMAP bmp = CreateCompatibleBitmap(hdc, w, h);
                HGDIOBJ oldBmp = SelectObject(memDC, bmp);

                HBRUSH bgBrush = CreateSolidBrush(RGB(5, 6, 12));
                FillRect(memDC, &rc, bgBrush);
                DeleteObject(bgBrush);

                if (!g_app.webviewRevealed) {
                    int cx = w / 2;
                    int cy = h / 2 - 22;

                    // Subtle glowing concentric cyan/violet loading rings
                    int pulse = (g_app.splashTick % 36);
                    int r1 = 56 + (pulse < 18 ? pulse : 36 - pulse);
                    int r2 = 76 + (pulse < 18 ? pulse / 2 : (36 - pulse) / 2);

                    HBRUSH nullBrush = (HBRUSH)GetStockObject(NULL_BRUSH);
                    HGDIOBJ oldBr = SelectObject(memDC, nullBrush);

                    HPEN pen1 = CreatePen(PS_SOLID, 2, RGB(0, 150, 185));
                    HGDIOBJ oldPen = SelectObject(memDC, pen1);
                    Ellipse(memDC, cx - r1, cy - r1, cx + r1, cy + r1);

                    HPEN pen2 = CreatePen(PS_SOLID, 1, RGB(78, 52, 138));
                    SelectObject(memDC, pen2);
                    Ellipse(memDC, cx - r2, cy - r2, cx + r2, cy + r2);

                    SelectObject(memDC, oldPen);
                    SelectObject(memDC, oldBr);
                    DeleteObject(pen1);
                    DeleteObject(pen2);

                    // Crisp centered PULSE icon
                    if (g_app.hSplashIcon) {
                        DrawIconEx(memDC, cx - 44, cy - 44, g_app.hSplashIcon, 88, 88, 0, nullptr, DI_NORMAL);
                    }

                    // Wordmark
                    SetBkMode(memDC, TRANSPARENT);
                    HFONT hTitleFont = CreateFontW(
                        -28, 0, 0, 0, FW_BOLD, FALSE, FALSE, FALSE,
                        DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
                        CLEARTYPE_QUALITY, DEFAULT_PITCH | FF_SWISS, L"Segoe UI"
                    );
                    HGDIOBJ oldFont = SelectObject(memDC, hTitleFont);
                    SetTextColor(memDC, RGB(236, 242, 255));
                    RECT textRc{0, cy + 68, w, cy + 110};
                    DrawTextW(memDC, L"PULSE", -1, &textRc, DT_CENTER | DT_SINGLELINE | DT_VCENTER);

                    // Animated neon loading line
                    int barW = 140;
                    int barX = cx - barW / 2;
                    int barY = cy + 118;
                    RECT trackRc{barX, barY, barX + barW, barY + 3};
                    HBRUSH trackBr = CreateSolidBrush(RGB(26, 32, 54));
                    FillRect(memDC, &trackRc, trackBr);
                    DeleteObject(trackBr);

                    int segW = 46;
                    int travel = barW - segW;
                    int offset = (g_app.splashTick * 6) % (travel * 2);
                    if (offset > travel) offset = travel * 2 - offset;
                    RECT fillRc{barX + offset, barY, barX + offset + segW, barY + 3};
                    HBRUSH fillBr = CreateSolidBrush(RGB(0, 228, 255));
                    FillRect(memDC, &fillRc, fillBr);
                    DeleteObject(fillBr);

                    SelectObject(memDC, oldFont);
                    DeleteObject(hTitleFont);
                }

                BitBlt(hdc, 0, 0, w, h, memDC, 0, 0, SRCCOPY);
                SelectObject(memDC, oldBmp);
                DeleteObject(bmp);
                DeleteDC(memDC);
            }
            EndPaint(hwnd, &ps);
            return 0;
        }

        case WM_SIZE:
            ResizeWebView();
            return 0;

        case WM_APP_WEBMSG: {
            auto* payload = reinterpret_cast<std::string*>(lParam);
            if (payload && g_app.webview) {
                std::wstring w = Utf8ToWide(*payload);
                g_app.webview->PostWebMessageAsJson(w.c_str());
            }
            delete payload;
            return 0;
        }

        case WM_CLOSE:
            DestroyWindow(hwnd);
            return 0;

        case WM_DESTROY:
            StopWorker();
            if (g_app.webview) {
                g_app.webview->Release();
                g_app.webview = nullptr;
            }
            if (g_app.controller) {
                g_app.controller->Close();
                g_app.controller->Release();
                g_app.controller = nullptr;
            }
            PostQuitMessage(0);
            return 0;
    }
    return DefWindowProcW(hwnd, msg, wParam, lParam);
}

// ============================================================================
// Entry Point
// ============================================================================

int WINAPI wWinMain(HINSTANCE hInstance, HINSTANCE, PWSTR, int nCmdShow) {
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);

    // Single-instance check: instantly focus existing window if already open
    HANDLE mutex = CreateMutexW(nullptr, TRUE, L"Local\\PULSE_YouTube_Downloader_SingleInstance");
    if (GetLastError() == ERROR_ALREADY_EXISTS) {
        HWND existing = FindWindowW(L"PULSE_MainWindow", nullptr);
        if (existing) {
            if (IsIconic(existing)) ShowWindow(existing, SW_RESTORE);
            SetForegroundWindow(existing);
        }
        if (mutex) CloseHandle(mutex);
        return 0;
    }

    HRESULT hrCo = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);

    g_app.baseDir = GetExeDir();
    g_app.uiDir = g_app.baseDir + L"\\ui";
    g_app.dataDir = g_app.baseDir + L"\\data";
    g_app.wvDataDir = g_app.dataDir + L"\\webview2";
    CreateDirectoryW(g_app.dataDir.c_str(), nullptr);
    DeleteFileW((g_app.dataDir + L"\\startup.log").c_str());
    LogBoot("wWinMain_start");

    HICON hIconBig = (HICON)LoadImageW(hInstance, MAKEINTRESOURCEW(IDI_PULSE), IMAGE_ICON, 48, 48, LR_DEFAULTCOLOR);
    HICON hIconSmall = (HICON)LoadImageW(hInstance, MAKEINTRESOURCEW(IDI_PULSE), IMAGE_ICON, 16, 16, LR_DEFAULTCOLOR);
    g_app.hSplashIcon = (HICON)LoadImageW(hInstance, MAKEINTRESOURCEW(IDI_PULSE), IMAGE_ICON, 128, 128, LR_DEFAULTCOLOR);

    WNDCLASSEXW wc{sizeof(wc)};
    wc.lpfnWndProc = WndProc;
    wc.hInstance = hInstance;
    wc.hIcon = hIconBig;
    wc.hIconSm = hIconSmall;
    wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    wc.hbrBackground = CreateSolidBrush(RGB(5, 6, 12));
    wc.lpszClassName = L"PULSE_MainWindow";
    RegisterClassExW(&wc);

    // Center nicely on primary screen with DPI awareness
    UINT sysDpi = GetDpiForSystem();
    float scale = sysDpi ? (sysDpi / 96.0f) : 1.0f;
    int winW = (int)(1060 * scale);
    int winH = (int)(760 * scale);
    int screenW = GetSystemMetrics(SM_CXSCREEN);
    int screenH = GetSystemMetrics(SM_CYSCREEN);
    int posX = (screenW - winW) / 2;
    int posY = (screenH - winH) / 2;

    DWORD style = WS_POPUP | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_SYSMENU | WS_CLIPCHILDREN;
    g_app.hwnd = CreateWindowExW(
        WS_EX_APPWINDOW,
        L"PULSE_MainWindow",
        L"PULSE — YouTube Downloader",
        style,
        posX, posY, winW, winH,
        nullptr, nullptr, hInstance, nullptr
    );

    // Native dark mode, Windows 11 rounded corners, and drop shadow
    BOOL darkMode = TRUE;
    DwmSetWindowAttribute(g_app.hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, &darkMode, sizeof(darkMode));
    DWORD cornerPref = DWMWCP_ROUND;
    DwmSetWindowAttribute(g_app.hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, &cornerPref, sizeof(cornerPref));
    MARGINS shadow{0, 0, 0, 1};
    DwmExtendFrameIntoClientArea(g_app.hwnd, &shadow);

    // Animate native obsidian splash immediately while WebView2 warms up invisibly
    SetTimer(g_app.hwnd, IDT_SPLASH_ANIM, 30, nullptr);
    ShowWindow(g_app.hwnd, nCmdShow);
    UpdateWindow(g_app.hwnd);

    // Spin up WebView2 asynchronously (loads UI straight from disk via pulse.local)
    InitWebView2();

    MSG msg{};
    while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }

    if (SUCCEEDED(hrCo)) CoUninitialize();
    if (mutex) CloseHandle(mutex);
    return 0;
}
