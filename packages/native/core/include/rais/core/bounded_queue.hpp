#ifndef RAIS__CORE__BOUNDED_QUEUE_HPP_
#define RAIS__CORE__BOUNDED_QUEUE_HPP_

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <mutex>
#include <utility>
#include <vector>

#include "rais/core/types.hpp"

namespace rais::core
{
struct QueueStats
{
  std::size_t size{0};
  std::size_t capacity{0};
  std::size_t high_water_mark{0};
  std::uint64_t dropped{0};
};

// Hands values from one thread to another. A full queue refuses the new value, so what is already
// waiting keeps its order and the producer never blocks on a slow consumer.
template <typename T>
class BoundedQueue
{
public:
  explicit BoundedQueue(std::size_t capacity) : capacity_(capacity)
  {
    if (capacity == 0) {
      throw Error(ErrorCode::INVALID_ARGUMENT, "queue capacity must be greater than 0");
    }
  }

  // Returns false and counts a drop when the queue is full.
  bool try_push(T value)
  {
    std::lock_guard<std::mutex> lock(mutex_);
    if (values_.size() >= capacity_) {
      ++dropped_;
      return false;
    }
    values_.push_back(std::move(value));
    high_water_mark_ = std::max(high_water_mark_, values_.size());
    return true;
  }

  // Takes everything at once, so the lock is not held while the values are processed.
  std::vector<T> drain_all()
  {
    std::lock_guard<std::mutex> lock(mutex_);
    return std::exchange(values_, {});
  }

  QueueStats stats() const
  {
    std::lock_guard<std::mutex> lock(mutex_);
    return {values_.size(), capacity_, high_water_mark_, dropped_};
  }

private:
  const std::size_t capacity_;
  mutable std::mutex mutex_;
  std::vector<T> values_;
  std::size_t high_water_mark_{0};
  std::uint64_t dropped_{0};
};
}  // namespace rais::core

#endif  // RAIS__CORE__BOUNDED_QUEUE_HPP_
