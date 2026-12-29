#include "rais/analytics/localization_trust.hpp"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <utility>

#include "rais/core/types.hpp"

namespace rais::analytics
{
namespace
{
std::string text(const char * format, double a, double b = 0.0)
{
  char buffer[160];
  std::snprintf(buffer, sizeof buffer, format, a, b);
  return buffer;
}

LocalizationTrust unknown(EvidenceTag tag, std::string summary)
{
  return {std::nullopt, TrustLevel::UNKNOWN, {tag}, std::nullopt, std::move(summary)};
}

double to_degrees(double angle)
{
  return angle * 180.0 / EIGEN_PI;
}
}  // namespace

const char * to_string(TrustLevel level)
{
  switch (level) {
    case TrustLevel::OK:
      return "OK";
    case TrustLevel::DEGRADED:
      return "DEGRADED";
    case TrustLevel::LOST:
      return "LOST";
    case TrustLevel::UNKNOWN:
      break;
  }
  return "UNKNOWN";
}

const char * to_string(EvidenceTag tag)
{
  switch (tag) {
    case EvidenceTag::NO_MAP:
      return "NO_MAP";
    case EvidenceTag::FEW_RETURNS:
      return "FEW_RETURNS";
    case EvidenceTag::BETTER_POSE_NEARBY:
      return "BETTER_POSE_NEARBY";
    case EvidenceTag::FITS_NOWHERE:
      return "FITS_NOWHERE";
    case EvidenceTag::MAP_CHANGED:
      return "MAP_CHANGED";
    case EvidenceTag::POSE_JUMP:
      return "POSE_JUMP";
    case EvidenceTag::POSE_INVALID:
      break;
  }
  return "POSE_INVALID";
}

LocalizationTrust judge(const ScanEvidence & evidence, const TrustConfig & config)
{
  if (evidence.valid < config.min_valid || evidence.valid == 0.0) {
    return unknown(
      EvidenceTag::FEW_RETURNS,
      text("Only %.0f %% of the beams hit something", 100.0 * evidence.valid));
  }
  const bool is_better_elsewhere =
    evidence.match_gain() > config.lost_gain &&
    (evidence.match_offset > config.lost_offset || evidence.match_yaw > config.lost_yaw);
  LocalizationTrust result;
  result.scan_match_residual_m = evidence.residual;
  if (is_better_elsewhere) {
    result.score = 0.0;
    result.level = TrustLevel::LOST;
    result.evidence_tags = {EvidenceTag::BETTER_POSE_NEARBY};
    result.summary = text(
      "The scan fits better %.2f m away and turned by %.0f degrees", evidence.match_offset,
      to_degrees(evidence.match_yaw));
    return result;
  }
  if (evidence.fit < config.lost_fit) {
    result.score = 0.0;
    result.level = TrustLevel::LOST;
    result.evidence_tags = {EvidenceTag::FITS_NOWHERE};
    result.summary = text(
      "Only %.0f %% of the scan fits the map, and no pose nearby is better", 100.0 * evidence.fit);
    return result;
  }
  const double pull =
    evidence.match_gain() > config.lost_gain
      ? std::max(evidence.match_offset / config.lost_offset, evidence.match_yaw / config.lost_yaw)
      : 0.0;
  result.score = std::clamp(std::min(evidence.match_fit, 1.0 - 0.5 * pull), 0.0, 1.0);
  if (evidence.unexplained > config.changed_share) {
    result.level = TrustLevel::DEGRADED;
    result.evidence_tags = {EvidenceTag::MAP_CHANGED};
    result.summary = text(
      "The pose fits, but the map cannot explain %.0f %% of the scan",
      100.0 * evidence.unexplained);
  } else {
    result.level = TrustLevel::OK;
    result.summary = text("%.0f %% of the scan fits the map", 100.0 * evidence.fit);
  }
  return result;
}

TrustEstimator::TrustEstimator(const TrustConfig & config, const SearchOptions & options)
: config_(config), options_(options)
{
  if (config.needed == 0 || config.needed > config.window) {
    throw core::Error(core::ErrorCode::INVALID_ARGUMENT, "needed must be between 1 and the window");
  }
}

void TrustEstimator::set_map(const OccupancyGrid & grid)
{
  map_.emplace(grid);
  reset();
}

void TrustEstimator::reset()
{
  recent_.clear();
  level_ = TrustLevel::UNKNOWN;
  last_.reset();
  jump_shown_for_ = 0;
}

LocalizationTrust TrustEstimator::update(
  const LaserScan & scan, const Pose & robot_in_map, const std::optional<Pose> & robot_in_odom,
  const Pose & sensor_in_robot)
{
  if (!map_ || !map_->has_obstacles()) {
    reset();
    return unknown(EvidenceTag::NO_MAP, "There is no map with walls to compare the scan with");
  }
  const Pose sensor = robot_in_map * sensor_in_robot;
  if (!sensor.matrix().allFinite()) {
    // Without a pose the scan fits nowhere, which is what a robot that lost itself looks like.
    reset();
    return unknown(EvidenceTag::POSE_INVALID, "The pose is not finite");
  }
  LocalizationTrust result = filter(judge(measure(*map_, scan, sensor, options_), config_));

  if (robot_in_odom && !robot_in_odom->matrix().allFinite()) {
    last_.reset();
    result.evidence_tags.push_back(EvidenceTag::POSE_INVALID);
  } else if (robot_in_odom) {
    const Poses now{robot_in_map, *robot_in_odom};
    if (last_ && jumped(now)) {
      jump_shown_for_ = config_.window;
    }
    last_ = now;
  }
  if (jump_shown_for_ == 0) {
    return result;
  }
  // A jump can also be a correction, so it alone does not mean LOST.
  --jump_shown_for_;
  result.evidence_tags.push_back(EvidenceTag::POSE_JUMP);
  if (result.level == TrustLevel::OK || result.level == TrustLevel::DEGRADED) {
    result.level = TrustLevel::DEGRADED;
    result.score = 0.5 * *result.score;
    result.summary += "; the pose jumped";
  }
  return result;
}

// Both estimates tell how the robot moved since the last scan. Localization may correct the
// odometry a little at a time; more at once means that one of the two is wrong.
bool TrustEstimator::jumped(const Poses & now) const
{
  const Pose by_map = last_->in_map.inverse() * now.in_map;
  const Pose by_odometry = last_->in_odom.inverse() * now.in_odom;
  const Pose difference = by_odometry.inverse() * by_map;
  const double allowed = config_.jump_per_travel * by_odometry.translation().norm();
  const double turn_allowed = config_.jump_per_travel * std::abs(yaw_of(by_odometry));
  return difference.translation().norm() > config_.jump_distance + allowed ||
         std::abs(yaw_of(difference)) > config_.jump_yaw + turn_allowed;
}

// Keeps the level until enough new verdicts agree on another one.
LocalizationTrust TrustEstimator::filter(const LocalizationTrust & verdict)
{
  recent_.push_back(verdict);
  if (recent_.size() > config_.window) {
    recent_.pop_front();
  }
  const auto votes = [this](TrustLevel level) {
    return static_cast<std::size_t>(std::ranges::count(recent_, level, &LocalizationTrust::level));
  };
  // A tie goes to the worse one.
  TrustLevel favourite = TrustLevel::LOST;
  for (const auto level : {TrustLevel::DEGRADED, TrustLevel::OK, TrustLevel::UNKNOWN}) {
    if (votes(level) > votes(favourite)) {
      favourite = level;
    }
  }
  // The second case: the verdicts flicker, and none agrees with what is being reported.
  if (
    votes(favourite) >= config_.needed ||
    (recent_.size() == config_.window && votes(level_) == 0)) {
    level_ = favourite;
  }
  if (level_ == verdict.level) {
    return verdict;
  }
  const auto same = std::find_if(
    recent_.rbegin(), recent_.rend(), [this](const auto & entry) { return entry.level == level_; });
  if (same != recent_.rend()) {
    return *same;
  }
  LocalizationTrust undecided;
  undecided.summary = "Not enough scans agree yet";
  return undecided;
}
}  // namespace rais::analytics
