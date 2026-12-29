#ifndef RAIS__ANALYTICS__LOCALIZATION_TRUST_HPP_
#define RAIS__ANALYTICS__LOCALIZATION_TRUST_HPP_

#include <cstddef>
#include <deque>
#include <optional>
#include <string>
#include <vector>

#include "rais/analytics/grid_map.hpp"
#include "rais/analytics/scan_evidence.hpp"

namespace rais::analytics
{
enum class TrustLevel
{
  OK,
  DEGRADED,  // the pose may be right, but the map has changed or the pose has just jumped
  LOST,
  UNKNOWN  // nothing could be judged
};

enum class EvidenceTag
{
  NO_MAP,
  FEW_RETURNS,
  BETTER_POSE_NEARBY,
  FITS_NOWHERE,
  MAP_CHANGED,
  POSE_JUMP,
  POSE_INVALID
};

// The names of the LocalizationTrust contract.
const char * to_string(TrustLevel level);
const char * to_string(EvidenceTag tag);

struct LocalizationTrust
{
  std::optional<double> score;  // 1: trust the pose, 0: do not. Empty if the level is UNKNOWN
  TrustLevel level{TrustLevel::UNKNOWN};
  std::vector<EvidenceTag> evidence_tags;
  std::optional<double> scan_match_residual_m;
  std::string summary;
};

// The limits of the scan come from the rule baseline of ros-with-ai (trust_rule.py, 0.2.0).
struct TrustConfig
{
  double lost_offset{0.25};     // a better pose at least this far away, in m ...
  double lost_yaw{0.0873};      // ... or turned by this much, in rad ...
  double lost_gain{0.10};       // ... that explains this many more beams
  double lost_fit{0.20};        // or so few beams agree that no pose nearby makes sense
  double changed_share{0.08};   // more beams than this do not fit the map from the best pose
  double min_valid{0.10};       // beams that must hit something before anything is judged
  double jump_distance{0.25};   // the estimate moved this much further than the odometry, in m
  double jump_yaw{0.0873};      // or turned, in rad
  double jump_per_travel{0.1};  // allowed on top, because odometry slips on the way
  std::size_t window{4};        // LOST and DEGRADED need this many verdicts to look at ...
  std::size_t needed{3};        // ... and this many of them that agree, also to go away again
};

// The verdict on one scan alone.
LocalizationTrust judge(const ScanEvidence & evidence, const TrustConfig & config = {});

// Follows a robot. Not thread safe; one update takes a few ms, see scan_evidence.hpp.
class TrustEstimator
{
public:
  // Throws core::Error (INVALID_ARGUMENT) unless 0 < needed <= window.
  explicit TrustEstimator(const TrustConfig & config = {}, const SearchOptions & options = {});

  // Old verdicts say nothing about a new map.
  void set_map(const OccupancyGrid & grid);

  // The poses of the robot at the time of the scan. Odometry may be missing, for example when its
  // transform is late; then a jump of the estimate cannot be seen.
  LocalizationTrust update(
    const LaserScan & scan, const Pose & robot_in_map, const std::optional<Pose> & robot_in_odom,
    const Pose & sensor_in_robot);

  // Call it when the robot was away for a while.
  void reset();

private:
  struct Poses
  {
    Pose in_map;
    Pose in_odom;
  };

  LocalizationTrust filter(const LocalizationTrust & verdict);
  bool jumped(const Poses & now) const;

  TrustConfig config_;
  SearchOptions options_;
  std::optional<GridMap> map_;
  std::deque<LocalizationTrust> recent_;
  TrustLevel level_{TrustLevel::UNKNOWN};
  std::optional<Poses> last_;
  std::size_t jump_shown_for_{0};
};
}  // namespace rais::analytics

#endif  // RAIS__ANALYTICS__LOCALIZATION_TRUST_HPP_
