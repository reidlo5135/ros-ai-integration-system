#!/bin/sh
# Runs a command with ROS 2 sourced, unless the environment already has it. npm scripts and a VS Code
# started from the desktop do not read ~/.bashrc, and ROS is needed both to build and to run.
set -e
if [ -z "${AMENT_PREFIX_PATH:-}" ]; then
    setup="/opt/ros/${ROS_DISTRO:-jazzy}/setup.sh"
    if [ ! -f "$setup" ]; then
        echo "with-ros: $setup not found" >&2
        exit 1
    fi
    . "$setup"
fi
exec "$@"
