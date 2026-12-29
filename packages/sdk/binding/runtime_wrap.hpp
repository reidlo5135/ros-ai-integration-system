#ifndef RUNTIME_WRAP_HPP_
#define RUNTIME_WRAP_HPP_

#include <napi.h>

#include <atomic>
#include <cstdint>
#include <memory>
#include <optional>
#include <thread>

#include "rais/core/bounded_queue.hpp"
#include "rais/core/types.hpp"
#include "rais/runtime/runtime.hpp"

namespace rais::binding
{
// The JavaScript class "Runtime". Its constructor starts a runtime::Runtime.
//
// Samples go from the executor thread into a BoundedQueue. A thread-safe function then wakes the
// JS thread, which takes the whole queue. At most one wake-up is waiting at any time: with one per
// message, a blocked JS thread would collect them without a limit and the queue bound would be
// useless.
//
// Until stop() has finished, the object keeps itself alive and keeps the event loop running.
class RuntimeWrap : public Napi::ObjectWrap<RuntimeWrap>
{
public:
  static Napi::Function define(Napi::Env env);
  explicit RuntimeWrap(const Napi::CallbackInfo & info);
  ~RuntimeWrap() override;

private:
  using Queue = core::BoundedQueue<core::OdometrySample>;

  // Outlives this object when a wake-up is still waiting. "self" is null once stop() finished.
  struct Link
  {
    RuntimeWrap * self;
  };
  static void on_wake(Napi::Env env, Napi::Function, Link * link, void *);
  using WakeFunction = Napi::TypedThreadSafeFunction<Link, void, &RuntimeWrap::on_wake>;

  // JavaScript methods
  Napi::Value list_topics(const Napi::CallbackInfo & info);
  Napi::Value subscribe_odometry(const Napi::CallbackInfo & info);
  void unsubscribe(const Napi::CallbackInfo & info);
  Napi::Value diagnostics(const Napi::CallbackInfo & info);
  void on_failure(const Napi::CallbackInfo & info);
  Napi::Value stop(const Napi::CallbackInfo & info);

  void wake();                  // any thread
  void deliver(Napi::Env env);  // JS thread, as everything below
  void finish_stop(Napi::Env env);
  void join_threads();
  void stop_at_cleanup();
  static void register_exit_handler();
  void close_link();
  void require_open() const;

  std::unique_ptr<runtime::Runtime> runtime_;
  std::size_t queue_capacity_{0};
  std::shared_ptr<Queue> queue_;  // of the latest subscription
  std::uint32_t subscription_id_{0};
  Napi::FunctionReference on_sample_;
  Napi::FunctionReference on_failure_;

  Link * link_{nullptr};  // deleted by the finalizer of wake_function_
  WakeFunction wake_function_;
  std::atomic<bool> wake_pending_{false};
  std::atomic<bool> failed_{false};

  bool stopping_{false};              // stop() was called
  std::atomic<bool> stopped_{false};  // the executor is joined
  std::thread stop_thread_;
  std::optional<Napi::Promise::Deferred> stop_deferred_;
  Napi::Reference<Napi::Promise> stop_promise_;
  Napi::Env::CleanupHook<void (*)(RuntimeWrap *), RuntimeWrap> cleanup_hook_;
};
}  // namespace rais::binding

#endif  // RUNTIME_WRAP_HPP_
