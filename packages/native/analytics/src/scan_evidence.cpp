#include "rais/analytics/scan_evidence.hpp"

#include <algorithm>
#include <cmath>
#include <numbers>

namespace rais::analytics
{
namespace
{
constexpr double DEGREE = std::numbers::pi / 180.0;
// A beam this much longer than the map allows went through a mapped wall.
constexpr double PASSED = 0.20;
constexpr int FINE_STEPS = 4;
// Among near ties the pose closest to the estimate wins, so that a corridor is no offset.
constexpr double PENALTY_PER_M = 0.02;
constexpr double PENALTY_PER_RAD = 0.02;

struct Match
{
  double score{-1.0};
  Eigen::Vector2d shift{Eigen::Vector2d::Zero()};
  double yaw{0.0};
  double fit{0.0};
};

// Tries every shift of a square grid, for every angle, around the given center.
void search(
  const GridMap & map, const Eigen::Matrix2Xd & beams, const Pose & sensor, const Match & center,
  double reach, double step, double yaw_reach, double yaw_step, Match & best)
{
  const int shifts = static_cast<int>(std::lround(reach / step));
  const int turns = static_cast<int>(std::lround(yaw_reach / yaw_step));
  Eigen::Matrix2Xd ends(2, beams.cols());
  for (int turn = -turns; turn <= turns; ++turn) {
    const double yaw = center.yaw + turn * yaw_step;
    ends.noalias() = (sensor.linear() * Eigen::Rotation2Dd(yaw).toRotationMatrix()) * beams;
    ends.colwise() += sensor.translation() + center.shift;
    for (int row = -shifts; row <= shifts; ++row) {
      for (int column = -shifts; column <= shifts; ++column) {
        const Eigen::Vector2d move(column * step, row * step);
        Eigen::Index count = 0;
        for (Eigen::Index i = 0; i < ends.cols(); ++i) {
          count += map.agrees_at(ends.col(i) + move) ? 1 : 0;
        }
        const double fit = static_cast<double>(count) / static_cast<double>(ends.cols());
        const Eigen::Vector2d shift = center.shift + move;
        const double score = fit - PENALTY_PER_M * shift.norm() - PENALTY_PER_RAD * std::abs(yaw);
        if (score > best.score) {
          best = {score, shift, yaw, fit};
        }
      }
    }
  }
}

Match best_pose_nearby(
  const GridMap & map, const Eigen::Matrix2Xd & beams, const Pose & sensor, double radius)
{
  Match best;
  search(map, beams, sensor, Match{}, radius, 0.10, 15.0 * DEGREE, 3.0 * DEGREE, best);
  // One fine step is not enough: 3 degrees move the end of a beam by 0.6 m at 12 m.
  for (int i = 0; i < FINE_STEPS; ++i) {
    const Match center = best;
    search(map, beams, sensor, center, 0.05, 0.05, 1.5 * DEGREE, 0.5 * DEGREE, best);
    if (best.score == center.score) {
      break;
    }
  }
  return best;
}
}  // namespace

ScanEvidence measure(
  const GridMap & map, const LaserScan & scan, const Pose & sensor, const SearchOptions & options)
{
  ScanEvidence evidence;
  Eigen::Matrix2Xd beams(2, static_cast<Eigen::Index>(scan.ranges.size()));
  Eigen::Index valid = 0;
  for (std::size_t i = 0; i < scan.ranges.size(); ++i) {
    const double range = scan.ranges[i];
    if (!(std::isfinite(range) && range >= scan.range_min && range < scan.range_max)) {
      continue;
    }
    const double angle = scan.angle_min + static_cast<double>(i) * scan.angle_increment;
    beams.col(valid++) = range * Eigen::Vector2d(std::cos(angle), std::sin(angle));
  }
  if (valid == 0) {
    return evidence;
  }
  beams.conservativeResize(Eigen::NoChange, valid);
  const auto count = static_cast<double>(valid);
  evidence.valid = count / static_cast<double>(scan.ranges.size());

  const Pose in_grid = map.to_grid(sensor);
  double agreeing = 0.0;
  double squares = 0.0;
  for (Eigen::Index i = 0; i < valid; ++i) {
    const double distance = map.distance_at(in_grid * Eigen::Vector2d(beams.col(i)));
    agreeing += distance < map.tolerance() ? 1.0 : 0.0;
    squares += distance * distance;
  }
  evidence.fit = agreeing / count;
  evidence.residual = std::sqrt(squares / count);

  const auto limit = static_cast<Eigen::Index>(std::max<std::size_t>(1, options.max_beams));
  const Eigen::Index stride = (valid + limit - 1) / limit;
  Eigen::Matrix2Xd thinned(2, (valid + stride - 1) / stride);
  for (Eigen::Index i = 0; i < thinned.cols(); ++i) {
    thinned.col(i) = beams.col(i * stride);
  }
  const Match match = best_pose_nearby(map, thinned, in_grid, options.radius);
  evidence.match_offset = match.shift.norm();
  evidence.match_yaw = std::abs(match.yaw);
  Pose matched = in_grid;
  matched.pretranslate(match.shift);
  matched.rotate(match.yaw);

  // A beam cannot be explained if it ends where no wall is, or if it went on through one. Maps are
  // not exact at the edge of a pillar, so a beam that misses it from a little aside is fine.
  double fitting = 0.0;
  double strange = 0.0;
  for (Eigen::Index i = 0; i < valid; ++i) {
    const Eigen::Vector2d beam = matched.linear() * beams.col(i);
    const double range = beam.norm();
    const bool agrees = map.distance_at(matched.translation() + beam) < map.tolerance();
    fitting += agrees ? 1.0 : 0.0;
    if (!agrees) {
      strange += 1.0;
      continue;
    }
    const Eigen::Vector2d left = Eigen::Vector2d(-beam.y(), beam.x()) * (map.tolerance() / range);
    const double heading = std::atan2(beam.y(), beam.x());
    const bool passed =
      std::ranges::all_of(std::initializer_list<double>{0.0, -1.0, 1.0}, [&](double aside) {
        const Eigen::Vector2d from = matched.translation() + aside * left;
        return range - map.cast(from, heading, scan.range_max) > PASSED;
      });
    strange += passed ? 1.0 : 0.0;
  }
  evidence.match_fit = fitting / count;
  evidence.unexplained = strange / count;
  return evidence;
}
}  // namespace rais::analytics
