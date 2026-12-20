#pragma once

#include <cstddef>
#include <cstdint>
#include <optional>
#include <utility>
#include <vector>

#include "lob/id_index.hpp"
#include "lob/order_pool.hpp"
#include "lob/price_levels.hpp"
#include "lob/types.hpp"

namespace lob {

// One resting order as queue_depth() reports it: qty is the size it rested with, remaining what is
// still open, seq its arrival number (lower is earlier in the queue).
struct QueuedOrder {
  uint64_t id;
  uint32_t qty;
  uint32_t remaining;
  uint64_t seq;
};

// One price level and its orders in time priority.
struct LevelQueue {
  int64_t price;
  uint64_t total_qty;
  std::vector<QueuedOrder> orders;
};

// Single-symbol limit order book. Each side keeps its price levels in a flat array over a window
// of ticks (PriceLevels), each level is an intrusive doubly linked FIFO of resting orders, the
// orders come from an OrderPool, and an IdIndex maps order ids to orders. Same public interface
// and rules as NaiveMatcher, which it is tested against.
class OrderBook {
 public:
  static constexpr std::size_t kDefaultWindowTicks = 4096;

  // `expected_resting_orders` sizes the id index so it never has to grow while the book holds
  // that many orders or fewer. Growing is still correct, just a slow path that allocates.
  //
  // Prices in [base_price, base_price + window_ticks) use the flat level array: no allocation and
  // O(1) level lookup. Any other price is still handled correctly, through a std::map per side
  // that is a SLOW PATH (it allocates and costs O(log n)). Pick the window to cover the prices
  // you expect; out_of_window_orders() tells you whether anything used the slow path.
  explicit OrderBook(std::size_t expected_resting_orders = 1024, int64_t base_price = 0,
                     std::size_t window_ticks = kDefaultWindowTicks)
      : bids_(base_price, window_ticks),
        asks_(base_price, window_ticks),
        index_(expected_resting_orders) {}

  // Hot-path API. Trades are written to `out`, which is cleared first and keeps its capacity, so
  // a buffer reused across calls stops allocating once it has grown to the largest result.
  // A rejected or non-matching call leaves `out` empty.
  void submit_limit(uint64_t id, Side side, int64_t price, uint32_t qty,
                    std::vector<Trade>& out);
  void submit_market(uint64_t id, Side side, uint32_t qty, std::vector<Trade>& out);
  void modify(uint64_t id, int64_t new_price, uint32_t new_qty, std::vector<Trade>& out);

  bool cancel(uint64_t id);

  // Convenience wrappers that return a fresh vector. They allocate; use the overloads above on
  // hot paths.
  std::vector<Trade> submit_limit(uint64_t id, Side side, int64_t price, uint32_t qty) {
    std::vector<Trade> out;
    submit_limit(id, side, price, qty, out);
    return out;
  }
  std::vector<Trade> submit_market(uint64_t id, Side side, uint32_t qty) {
    std::vector<Trade> out;
    submit_market(id, side, qty, out);
    return out;
  }
  std::vector<Trade> modify(uint64_t id, int64_t new_price, uint32_t new_qty) {
    std::vector<Trade> out;
    modify(id, new_price, new_qty, out);
    return out;
  }

  std::optional<int64_t> best_bid() const;
  std::optional<int64_t> best_ask() const;
  uint64_t total_qty_at(Side side, int64_t price) const;

  // (price, total qty) for every level on one side, best price first. Read-only, for display.
  std::vector<std::pair<int64_t, uint64_t>> depth(Side side) const;
  // Every level on one side, best price first, with its resting orders in time priority (queue
  // order). Read-only and allocating, for display and tests.
  std::vector<LevelQueue> queue_depth(Side side) const;

  bool is_resting(uint64_t id) const { return index_.contains(id); }

  // Id index statistics, so a benchmark can confirm the index never grew while it was timing.
  std::size_t resting_orders() const { return index_.size(); }
  std::size_t id_index_capacity() const { return index_.capacity(); }
  std::size_t id_index_resizes() const { return index_.resize_count(); }

  // Price window statistics. out_of_window_orders() is the number of orders that came to rest at
  // a price outside the window (the slow path), cumulative; zero means the fallback never ran.
  int64_t window_base() const { return bids_.base(); }
  std::size_t window_ticks() const { return bids_.window(); }
  std::size_t out_of_window_orders() const {
    return bids_.out_of_window_rests() + asks_.out_of_window_rests();
  }

  // Verifies the structural invariants of the book. For tests and debugging only.
  bool check_invariants() const;

 private:
  // Matches an incoming order against one side of the book (`book` is the opposite side).
  // `limit` empty means a market order. Returns the unfilled quantity.
  template <class Levels>
  uint32_t match_against(Levels& book, uint64_t takerId, bool takerIsBuy,
                         std::optional<int64_t> limit, uint32_t qty, std::vector<Trade>& out);

  template <class Levels>
  bool check_side(const Levels& book, Side side, std::size_t& counted) const;

  void rest(uint64_t id, Side side, int64_t price, uint32_t qty, uint32_t remaining);

  OrderPool pool_;  // owns the storage of every resting Order
  PriceLevels<true> bids_;
  PriceLevels<false> asks_;
  IdIndex index_;  // id -> Order*; the Orders themselves live in pool_
  uint64_t seq_ = 0;
};

}  // namespace lob
