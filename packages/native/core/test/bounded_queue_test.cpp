#include "rais/core/bounded_queue.hpp"

#include <gtest/gtest.h>

#include <cstdint>
#include <memory>
#include <thread>
#include <vector>

using rais::core::BoundedQueue;
using rais::core::Error;
using rais::core::ErrorCode;

TEST(BoundedQueue, RejectsZeroCapacity)
{
  try {
    BoundedQueue<int> queue(0);
    FAIL() << "capacity 0 was accepted";
  } catch (const Error & e) {
    EXPECT_EQ(e.code(), ErrorCode::INVALID_ARGUMENT);
  }
}

TEST(BoundedQueue, DrainsEverythingInOrder)
{
  BoundedQueue<int> queue(3);
  EXPECT_TRUE(queue.drain_all().empty());
  EXPECT_TRUE(queue.try_push(1));
  EXPECT_TRUE(queue.try_push(2));
  EXPECT_EQ(queue.drain_all(), (std::vector<int>{1, 2}));
  EXPECT_TRUE(queue.drain_all().empty());
}

TEST(BoundedQueue, FullQueueKeepsOldValuesAndCountsDrops)
{
  BoundedQueue<int> queue(2);
  EXPECT_TRUE(queue.try_push(1));
  EXPECT_TRUE(queue.try_push(2));
  EXPECT_FALSE(queue.try_push(3));
  EXPECT_FALSE(queue.try_push(4));
  EXPECT_EQ(queue.stats().dropped, 2u);
  EXPECT_EQ(queue.drain_all(), (std::vector<int>{1, 2}));

  EXPECT_TRUE(queue.try_push(5)) << "draining must make room again";
  EXPECT_EQ(queue.stats().dropped, 2u);
}

TEST(BoundedQueue, HighWaterMarkSurvivesDrain)
{
  BoundedQueue<int> queue(4);
  queue.try_push(1);
  queue.try_push(2);
  queue.try_push(3);
  queue.drain_all();
  queue.try_push(4);

  const auto stats = queue.stats();
  EXPECT_EQ(stats.size, 1u);
  EXPECT_EQ(stats.capacity, 4u);
  EXPECT_EQ(stats.high_water_mark, 3u);
}

TEST(BoundedQueue, AcceptsMoveOnlyValues)
{
  BoundedQueue<std::unique_ptr<int>> queue(1);
  EXPECT_TRUE(queue.try_push(std::make_unique<int>(7)));
  EXPECT_EQ(*queue.drain_all().at(0), 7);
}

// Every value is either drained in order or counted as dropped.
TEST(BoundedQueue, AccountsForEveryValueAcrossThreads)
{
  constexpr std::uint64_t COUNT = 200'000;
  BoundedQueue<std::uint64_t> queue(64);
  std::uint64_t drained = 0;
  std::uint64_t last = 0;
  bool ordered = true;
  const auto consume = [&] {
    for (const auto value : queue.drain_all()) {
      ordered = ordered && value > last;
      last = value;
      ++drained;
    }
  };

  std::thread producer([&queue] {
    for (std::uint64_t value = 1; value <= COUNT; ++value) {
      queue.try_push(value);
    }
  });
  while (drained + queue.stats().dropped < COUNT) {
    consume();
  }
  producer.join();
  consume();

  EXPECT_TRUE(ordered);
  EXPECT_EQ(drained + queue.stats().dropped, COUNT);
  EXPECT_LE(queue.stats().high_water_mark, 64u);
}
