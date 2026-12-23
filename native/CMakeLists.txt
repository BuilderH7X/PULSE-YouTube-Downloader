cmake_minimum_required(VERSION 3.20)
project(PULSE LANGUAGES CXX RC)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

set(WV2_DIR "${CMAKE_CURRENT_SOURCE_DIR}/deps/webview2/build/native")

add_executable(PULSE WIN32
    pulse.cpp
    pulse.rc
)

target_include_directories(PULSE PRIVATE "${WV2_DIR}/include")

target_compile_definitions(PULSE PRIVATE
    UNICODE
    _UNICODE
    WIN32_LEAN_AND_MEAN
    NOMINMAX
)

target_compile_options(PULSE PRIVATE /O2 /EHsc /utf-8 /W3)

target_link_libraries(PULSE PRIVATE
    "${WV2_DIR}/x64/WebView2LoaderStatic.lib"
    user32
    gdi32
    dwmapi
    shell32
    ole32
    shlwapi
    comctl32
    version
)

set_target_properties(PULSE PROPERTIES
    RUNTIME_OUTPUT_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/.."
    RUNTIME_OUTPUT_DIRECTORY_RELEASE "${CMAKE_CURRENT_SOURCE_DIR}/.."
    MSVC_RUNTIME_LIBRARY "MultiThreaded"
)
