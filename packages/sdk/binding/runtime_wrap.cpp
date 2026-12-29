#include "runtime_wrap.hpp"

#include <cstdlib>
#include <limits>
#include <string>
#include <utility>

#include "convert.hpp"

namespace rais::binding
{
using core::Error;
using core::ErrorCode;

namespace
{
constexpr std::int64_t DEFAULT_QUEUE_CAPACITY = 1024;
constexpr std::int64_t MAX_QUEUE_CAPACITY = 1'000'000;

// v0.1 runs one SDK per process. Atomic because worker threads load the same library.
std::atomic<RuntimeWrap *> running_sdk{nullptr};

// Calls a JavaScript callback. What it throws becomes an "uncaughtException", as with an event
// listener. It must not leave the loop of deliver(), or the samples after it would be lost.
void call_isolated(const Napi::Function & callback, Napi::Value argument)
{
  try {
    callback.Call({argument});
  } catch (const Napi::Error & e) {
    napi_fatal_exception(callback.Env(), e.Value());
  }
}
}  // namespace

Napi::Function RuntimeWrap::define(Napi::Env env)
{
  return DefineClass(
    env, "Runtime",
    {
      InstanceMethod<&RuntimeWrap::list_topics>("listTopics"),
      InstanceMethod<&RuntimeWrap::subscribe_odometry>("subscribeOdometry"),
      InstanceMethod<&RuntimeWrap::unsubscribe>("unsubscribe"),
      InstanceMethod<&RuntimeWrap::diagnostics>("diagnostics"),
      InstanceMethod<&RuntimeWrap::on_failure>("onFailure"),
      InstanceMethod<&RuntimeWrap::stop>("stop"),
    });
}

RuntimeWrap::RuntimeWrap(const Napi::CallbackInfo & info) : ObjectWrap(info)
{
  Napi::Env env = info.Env();
  with_error_code(env, [&] {
    const auto options = to_object(info[0], "options");
    // Runtime::start() checks the upper limit.
    const auto domain_id =
      to_integer(options.Get("domainId"), "options.domainId", 0, std::int64_t{1} << 31);
    const Napi::Value capacity = options.Get("queueCapacity");
    queue_capacity_ = static_cast<std::size_t>(
      capacity.IsUndefined()
        ? DEFAULT_QUEUE_CAPACITY
        : to_integer(capacity, "options.queueCapacity", 1, MAX_QUEUE_CAPACITY));
    queue_ = std::make_shared<Queue>(queue_capacity_);

    RuntimeWrap * none = nullptr;
    if (!running_sdk.compare_exchange_strong(none, this)) {
      throw Error(ErrorCode::INVALID_STATE, "another SDK is running in this process");
    }
    try {
      runtime_ = std::make_unique<runtime::Runtime>(runtime::RuntimeOptions{
        .domain_id = static_cast<std::size_t>(domain_id),
        .node_name = "rais_sdk",
        .on_failure =
          [this](const std::string &) {
            failed_ = true;
            wake();
          },
      });
      // No queue limit is needed here, because wake() keeps at most one call waiting.
      link_ = new Link{this};
      wake_function_ = WakeFunction::New(
        env, "rais-wake", 0, 1, link_, [](Napi::Env, void *, Link * link) { delete link; });
      runtime_->start();
      register_exit_handler();
    } catch (...) {
      close_link();
      running_sdk = nullptr;
      throw;
    }
  });

  // Hooks run in reverse order, so this one joins the executor before Node closes the thread-safe
  // function that the executor calls.
  cleanup_hook_ = env.AddCleanupHook(+[](RuntimeWrap * self) { self->stop_at_cleanup(); }, this);
  Ref();
}

RuntimeWrap::~RuntimeWrap() = default;

void RuntimeWrap::close_link()
{
  if (link_ != nullptr) {
    link_->self = nullptr;
    link_ = nullptr;
    wake_function_.Release();
  }
}

void RuntimeWrap::wake()
{
  // Set before the call and cleared before the queue is read, so no sample is left without a
  // wake-up.
  if (!wake_pending_.exchange(true)) {
    wake_function_.NonBlockingCall();
  }
}

void RuntimeWrap::on_wake(Napi::Env env, Napi::Function, Link * link, void *)
{
  // Node passes no env while it shuts down.
  if (static_cast<napi_env>(env) != nullptr && link->self != nullptr) {
    link->self->deliver(env);
  }
}

void RuntimeWrap::deliver(Napi::Env env)
{
  wake_pending_.exchange(false);
  // Read before the queue: the executor is joined then, so the queue holds the last samples.
  const bool stopped = stopped_;

  // A callback may call unsubscribe(), subscribeOdometry() or stop(), so look at the members again
  // for each sample. Samples of an ended subscription must not reach the callback of the next one.
  for (const auto & sample : queue_->drain_all()) {
    if (sample.subscription_id != subscription_id_) {
      break;
    }
    Napi::HandleScope scope(env);
    call_isolated(on_sample_.Value(), to_js(env, sample));
  }

  if (failed_ && !on_failure_.IsEmpty()) {
    Napi::HandleScope scope(env);
    const Napi::Function callback = on_failure_.Value();
    on_failure_.Reset();  // once
    call_isolated(
      callback,
      to_js_error(env, ErrorCode::INTERNAL_ERROR, runtime_->diagnostics().last_error).Value());
  }

  if (stopped) {
    finish_stop(env);
  }
}

void RuntimeWrap::require_open() const
{
  if (stopping_) {
    throw Error(ErrorCode::INVALID_STATE, "the SDK was stopped. Create a new one");
  }
}

Napi::Value RuntimeWrap::list_topics(const Napi::CallbackInfo & info)
{
  return with_error_code(info.Env(), [&]() -> Napi::Value {
    require_open();
    const auto topics = runtime_->list_topics();
    auto array = Napi::Array::New(info.Env(), topics.size());
    for (std::uint32_t n = 0; n < topics.size(); ++n) {
      array.Set(n, to_js(info.Env(), topics[n]));
    }
    return array;
  });
}

Napi::Value RuntimeWrap::subscribe_odometry(const Napi::CallbackInfo & info)
{
  return with_error_code(info.Env(), [&]() -> Napi::Value {
    require_open();
    const auto spec = to_subscription_spec(info[0]);
    const auto on_sample = to_function(info[1], "onSample");

    const auto queue = std::make_shared<Queue>(queue_capacity_);
    const auto id = runtime_->subscribe_odometry(spec, [this, queue](core::OdometrySample sample) {
      queue->try_push(std::move(sample));
      wake();
    });
    // The executor may already have woken this thread, but deliver() cannot run before this
    // function returns.
    queue_ = queue;
    subscription_id_ = id;
    on_sample_ = Napi::Persistent(on_sample);
    return Napi::Number::New(info.Env(), id);
  });
}

void RuntimeWrap::unsubscribe(const Napi::CallbackInfo & info)
{
  with_error_code(info.Env(), [&] {
    require_open();
    runtime_->unsubscribe(static_cast<std::uint32_t>(
      to_integer(info[0], "id", 1, std::numeric_limits<std::uint32_t>::max())));
    // What is still queued is discarded: after unsubscribe() the callback stays silent.
    subscription_id_ = 0;
    on_sample_.Reset();
    queue_->drain_all();
  });
}

Napi::Value RuntimeWrap::diagnostics(const Napi::CallbackInfo & info)
{
  auto diagnostics = runtime_->diagnostics();
  if (stopping_) {
    diagnostics.state = core::RuntimeState::STOPPED;
  }
  return to_js(info.Env(), diagnostics, queue_->stats());
}

void RuntimeWrap::on_failure(const Napi::CallbackInfo & info)
{
  with_error_code(info.Env(), [&] {
    require_open();
    on_failure_ = Napi::Persistent(to_function(info[0], "listener"));
    if (failed_) {
      wake();  // the failure came first
    }
  });
}

Napi::Value RuntimeWrap::stop(const Napi::CallbackInfo & info)
{
  return with_error_code(info.Env(), [&]() -> Napi::Value {
    if (!stopping_) {
      // Closing the DDS participant can take 200 ms, which must not block the event loop. A libuv
      // thread cannot do it: CycloneDDS leaves a thread-local destructor behind in every thread
      // that calls it, and libuv threads end after Node has unloaded this library.
      stop_thread_ = std::thread([this] {
        runtime_->stop();
        stopped_ = true;
        wake();
      });
      stopping_ = true;
      stop_deferred_.emplace(info.Env());
      stop_promise_ = Napi::Persistent(stop_deferred_->Promise());
    }
    return stop_promise_.Value();
  });
}

void RuntimeWrap::finish_stop(Napi::Env env)
{
  stop_thread_.join();
  close_link();
  on_sample_.Reset();
  on_failure_.Reset();
  cleanup_hook_.Remove(env);
  running_sdk = nullptr;
  stop_deferred_->Resolve(env.Undefined());
  Unref();
}

void RuntimeWrap::join_threads()
{
  runtime_->stop();
  if (stop_thread_.joinable()) {
    stop_thread_.join();
  }
}

void RuntimeWrap::stop_at_cleanup()
{
  join_threads();
  close_link();
  running_sdk = nullptr;
}

void RuntimeWrap::register_exit_handler()
{
  // process.exit() and an uncaught exception skip the cleanup hooks and go straight to exit(). The
  // executor would then run while the DDS library is destroyed, which crashes. Handlers run in
  // reverse order, so register this one now that the first start() has loaded the library.
  static const int registered = std::atexit([] {
    if (RuntimeWrap * self = running_sdk) {
      self->join_threads();
    }
  });
  (void)registered;
}
}  // namespace rais::binding
