# End-to-end test of nse_compare on hand-made order and trade files with a fake symbol (no NSE
# data). Two crossing orders trade in NSE and in the engine (an exact match); an IOC order trades
# in NSE but the converter skips it, so the engine misses that trade. An NSETEST pair at 03:00
# trades too and must stay out of the window.
file(MAKE_DIRECTORY ${OUT_DIR})
execute_process(COMMAND ${CONVERT} ${DATA_DIR}/nse_compare_orders.txt ${OUT_DIR}/fake.events
  RESULT_VARIABLE rc OUTPUT_QUIET ERROR_VARIABLE err)
if(NOT rc EQUAL 0)
  message(FATAL_ERROR "nse_convert failed (${rc}): ${err}")
endif()

execute_process(COMMAND ${COMPARE} ${DATA_DIR}/nse_compare_orders.txt ${DATA_DIR}/nse_compare_trades.txt
    ${OUT_DIR}/fake.events.contracts
  RESULT_VARIABLE rc OUTPUT_VARIABLE out ERROR_VARIABLE err)
if(NOT rc EQUAL 0)
  message(FATAL_ERROR "nse_compare failed (${rc}): ${err}")
endif()

foreach(expect
    "window \\(IST\\) +2024-04-10 09:15:00.500000 to 2024-04-10 09:15:00.500457\n"
    "NSE trades in window +2\n"
    "engine trades +1\n"
    "exact: same pair, price and quantity +1 +50.0%"
    "same pair, different price or quantity +0 +0.0%"
    "NSE trades the engine never produced +1 +50.0%"
    "engine trades NSE never produced +0 +0.0%"
    "one side is an IOC order \\(skipped\\) +1 +50.0% +1\n"
    "unexplained +0 +0.0% +0\n"
    "line 6 +09:15:00.500457 entry  B +100.10 x 50 +IOC  skipped: IOC order")
  if(NOT out MATCHES "${expect}")
    message(FATAL_ERROR "output does not match '${expect}':\n${out}")
  endif()
endforeach()

# A contracts file from a different order file must be refused.
file(WRITE ${OUT_DIR}/wrong.contracts "1,OTHER FUTSTK 25Apr2024\n2,FAKESYM FUTSTK 25Apr2024\n")
execute_process(COMMAND ${COMPARE} ${DATA_DIR}/nse_compare_orders.txt ${DATA_DIR}/nse_compare_trades.txt
    ${OUT_DIR}/wrong.contracts
  RESULT_VARIABLE rc OUTPUT_QUIET ERROR_QUIET)
if(NOT rc EQUAL 2)
  message(FATAL_ERROR "nse_compare accepted a contracts file that does not match (exit ${rc})")
endif()
