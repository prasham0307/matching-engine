#pragma once

#include <cstdint>

namespace lob {

enum class Side : uint8_t { Buy, Sell };

// Prices are integer ticks. seq is an arrival counter used for time priority (never a clock).
struct Order {
  uint64_t id;
  // Unused: OrderBook and NaiveMatcher always store 0 here. MatchingEngine keeps each resting
  // order's symbol in its own id table, not in this field.
  uint32_t symbol;
  Side side;
  int64_t price;
  uint32_t qty;
  uint32_t remaining;
  uint64_t seq;
  Order* prev = nullptr;  // intrusive FIFO links, owned by the book that holds the order
  Order* next = nullptr;
};

struct Trade {
  uint64_t makerId;
  uint64_t takerId;
  int64_t price;
  uint32_t qty;
};

}  // namespace lob
