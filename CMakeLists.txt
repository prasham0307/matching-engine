cmake_minimum_required(VERSION 3.20)
project(matching-engine LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

# ThreadSanitizer cannot be combined with AddressSanitizer, so it is a separate, non-default
# configuration:  cmake -S . -B build-tsan -DCMAKE_BUILD_TYPE=Debug -DLOB_TSAN=ON
option(LOB_TSAN "Build our targets with ThreadSanitizer instead of ASan and UBSan" OFF)

# Per-config flags. Applied only to our targets, not to fetched dependencies.
add_library(lob_flags INTERFACE)
if(LOB_TSAN)
  target_compile_options(lob_flags INTERFACE
    -Wall -Wextra -Wpedantic -g -O1 -fsanitize=thread -fno-omit-frame-pointer)
  target_link_options(lob_flags INTERFACE -fsanitize=thread)
else()
  target_compile_options(lob_flags INTERFACE
    -Wall -Wextra -Wpedantic
    $<$<CONFIG:Debug>:-fsanitize=address,undefined -fno-omit-frame-pointer>
    $<$<CONFIG:Release>:-O3>)
  target_link_options(lob_flags INTERFACE
    $<$<CONFIG:Debug>:-fsanitize=address,undefined>)
endif()

set(LOB_SOURCES src/naive_matcher.cpp src/order_book.cpp src/matching_engine.cpp src/replay.cpp
  src/nse_fao.cpp src/nse_events.cpp src/nse_compare.cpp)

if(EMSCRIPTEN)
  # WebAssembly build (emcmake cmake -S . -B build-wasm): the engine library plus web/, nothing
  # else. The native tests, benchmarks and tools are left out; web/CMakeLists.txt says why.
  add_library(lob STATIC ${LOB_SOURCES})
  target_include_directories(lob PUBLIC include)
  target_link_libraries(lob PUBLIC lob_flags)
  enable_testing()
  add_subdirectory(web)
  return()
endif()

include(FetchContent)
set(INSTALL_GTEST OFF CACHE BOOL "" FORCE)
set(BENCHMARK_ENABLE_TESTING OFF CACHE BOOL "" FORCE)
set(BENCHMARK_ENABLE_GTEST_TESTS OFF CACHE BOOL "" FORCE)
FetchContent_Declare(googletest
  URL https://github.com/google/googletest/archive/refs/tags/v1.14.0.tar.gz
  DOWNLOAD_EXTRACT_TIMESTAMP TRUE)
FetchContent_Declare(benchmark
  URL https://github.com/google/benchmark/archive/refs/tags/v1.8.3.tar.gz
  DOWNLOAD_EXTRACT_TIMESTAMP TRUE)
FetchContent_MakeAvailable(googletest benchmark)

add_library(lob STATIC ${LOB_SOURCES})
target_include_directories(lob PUBLIC include)
target_link_libraries(lob PUBLIC lob_flags)

enable_testing()
add_subdirectory(tests)
add_subdirectory(bench)
add_subdirectory(tools)
