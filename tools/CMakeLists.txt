add_executable(lob_demo demo.cpp)
target_link_libraries(lob_demo PRIVATE lob)

add_executable(lob_replay replay.cpp)
target_link_libraries(lob_replay PRIVATE lob)

add_executable(nse_convert nse_convert.cpp)
target_link_libraries(nse_convert PRIVATE lob)

add_executable(nse_compare nse_compare.cpp)
target_link_libraries(nse_compare PRIVATE lob)
