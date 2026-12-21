# WebAssembly build of the engine, for the demo site and the Node equivalence test. Reached only
# from an Emscripten configuration:
#
#   source ~/emsdk/emsdk_env.sh
#   emcmake cmake -S . -B build-wasm -DCMAKE_BUILD_TYPE=Release
#   cmake --build build-wasm -j
#   ctest --test-dir build-wasm --output-on-failure
#
# What the WASM build leaves out, and why:
# - bench/ (lob_latency, lob_pipeline, lob_bench, nse_replay_bench): they pin threads to cores
#   (sched_setaffinity), read /proc/cpuinfo and /proc/version for machine information, and
#   lob_pipeline needs two real threads spinning on a shared queue. None of that exists in a
#   browser: there is no core affinity, no /proc, and threads would need SharedArrayBuffer and
#   cross-origin isolation headers. Their timing is also meant for native code. The one piece of
#   bench_common.hpp used here is apply() and fold(), so the WASM checksum is computed by the
#   same code as lob_latency's (pin_to_core() and the /proc readers are compiled but never called).
# - tests/ (GoogleTest): the suite includes the SPSC queue's two-thread stress tests and the CLI
#   tests run native executables. Engine equivalence in WASM is checked instead by
#   web/test/equivalence.mjs against the native checksums and hashes.
# - tools/ (lob_demo, lob_replay, nse_convert, nse_compare): command-line programs that read and
#   write files and the terminal. Their engine paths (replay, NSE parse and convert) are exposed
#   through the bindings instead, taking text or bytes.
# - Google Benchmark and GoogleTest are not fetched at all.

add_executable(lob_wasm bindings.cpp)
target_link_libraries(lob_wasm PRIVATE lob)
target_include_directories(lob_wasm PRIVATE ${CMAKE_SOURCE_DIR}/bench)  # apply() and fold()
set_target_properties(lob_wasm PROPERTIES OUTPUT_NAME lob SUFFIX ".mjs")
target_link_options(lob_wasm PRIVATE
  -lembind
  -sMODULARIZE=1
  -sEXPORT_ES6=1
  -sEXPORT_NAME=createLob
  -sENVIRONMENT=web,worker,node
  -sALLOW_MEMORY_GROWTH=1
  -sMAXIMUM_MEMORY=4GB)

# The site imports the module from web/src/wasm/ (not tracked; built here).
add_custom_command(TARGET lob_wasm POST_BUILD
  COMMAND ${CMAKE_COMMAND} -E make_directory ${CMAKE_SOURCE_DIR}/web/src/wasm
  COMMAND ${CMAKE_COMMAND} -E copy $<TARGET_FILE_DIR:lob_wasm>/lob.mjs $<TARGET_FILE_DIR:lob_wasm>/lob.wasm
          ${CMAKE_SOURCE_DIR}/web/src/wasm/)

# Same engine as native: the lob_latency checksum, the golden replay and the synthetic replay hash.
# CMAKE_CROSSCOMPILING_EMULATOR is the node that the Emscripten toolchain runs WASM with.
add_test(NAME WasmEquivalence
  COMMAND ${CMAKE_CROSSCOMPILING_EMULATOR} ${CMAKE_CURRENT_SOURCE_DIR}/test/equivalence.mjs
          $<TARGET_FILE_DIR:lob_wasm>/lob.mjs ${CMAKE_SOURCE_DIR}/tests/data)
set_tests_properties(WasmEquivalence PROPERTIES TIMEOUT 600)
