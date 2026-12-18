# End-to-end test of nse_convert on a hand-made order file with a fake symbol (no NSE data):
# the events written, the contracts side file, every skip reason, and that lob_replay accepts
# the output.
file(MAKE_DIRECTORY ${OUT_DIR})
set(events ${OUT_DIR}/fake.events)

execute_process(COMMAND ${CONVERT} ${DATA_DIR}/nse_fake_orders.txt ${events}
  RESULT_VARIABLE rc OUTPUT_VARIABLE out ERROR_VARIABLE err)
if(NOT rc EQUAL 0)
  message(FATAL_ERROR "nse_convert failed (${rc}): ${err}")
endif()

file(STRINGS ${events} got REGEX "^[^#]")
file(STRINGS ${DATA_DIR}/nse_fake_expected_events.csv want)
if(NOT got STREQUAL want)
  message(FATAL_ERROR "events differ\n got: ${got}\nwant: ${want}")
endif()

file(STRINGS ${events}.contracts contracts REGEX "^[^#]")
if(NOT contracts STREQUAL "1,FAKESYM FUTSTK 25Apr2024;2,FAKESYM OPTSTK 25Apr2024 100.00 CE")
  message(FATAL_ERROR "contracts file: ${contracts}")
endif()

foreach(expect
    "records read +16\n"
    "events written +10 \\(LIMIT 4, MARKET 1, MODIFY 2, CANCEL 3\\)"
    "records skipped +8\n"
    "pre-open record +1\n"
    "spread or combination order +2\n"
    "stop-loss order +1\n"
    "modify or cancel of an IOC order +1\n"
    "modify or cancel of a skipped order +0\n"
    "modify or cancel of an order with no entry in the file +1\n"
    "entry whose order number another contract already uses +1\n"
    "record after the order's cancel +1\n"
    "price not a multiple of the 5-paise tick +0\n"
    "contracts +2 seen, 2 with written events"
    "time span \\(IST\\) +2024-04-10 09:15:00.500000 to 2024-04-10 09:15:00.500000")
  if(NOT out MATCHES "${expect}")
    message(FATAL_ERROR "summary does not match '${expect}':\n${out}")
  endif()
endforeach()

execute_process(COMMAND ${REPLAY} ${events} --verify
  RESULT_VARIABLE rc OUTPUT_VARIABLE out ERROR_VARIABLE err)
if(NOT rc EQUAL 0)
  message(FATAL_ERROR "lob_replay --verify on the converted file failed (${rc}): ${out}${err}")
endif()
