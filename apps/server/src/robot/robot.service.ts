import { Inject, Injectable } from "@nestjs/common";
import type { Robot } from "@rais/contracts";
import { ApiException } from "../common/errors.js";
import { SERVER_CONFIG, type RobotConfig, type ServerConfig } from "../config.js";
import { FeatureRegistry } from "../feature-registry/feature-registry.js";
import { Database, type Row } from "../storage/database.js";

/** The robots come from the configuration. Rows of removed robots stay for their sessions. */
@Injectable()
export class RobotService {
    readonly #configured: Map<string, RobotConfig>;

    constructor(
        private readonly db: Database,
        features: FeatureRegistry,
        @Inject(SERVER_CONFIG) { robots }: ServerConfig,
    ) {
        this.#configured = new Map(robots.map((robot) => [robot.id, robot]));
        for (const { id, featureId } of robots) {
            if (featureId !== null && !features.get(featureId)) {
                throw new Error(
                    `Robot ${id} uses the feature ${featureId}, which is not registered`,
                );
            }
        }
        db.write(() => {
            for (const { id, displayName, connection, featureId } of robots) {
                db.run(
                    `INSERT INTO robots VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET
                        display_name = excluded.display_name,
                        connection_profile_id = excluded.connection_profile_id,
                        feature_id = excluded.feature_id`,
                    id,
                    displayName,
                    connection.id,
                    featureId,
                );
            }
        });
    }

    get(id: string): Robot {
        const row = this.db.get("SELECT * FROM robots WHERE id = ?", id);
        if (!row) throw new ApiException("NOT_FOUND", `No robot ${id}`);
        return toRobot(row);
    }

    /** Undefined for a robot that is not in the configuration any more. */
    configuration(id: string): RobotConfig | undefined {
        return this.#configured.get(id);
    }
}

export function toRobot(row: Row): Robot {
    return {
        id: row.id as string,
        displayName: row.display_name as string,
        connectionProfileId: row.connection_profile_id as string,
        featureId: row.feature_id as string | null,
    };
}

export function toRobotDto({
    id,
    displayName,
    featureId,
}: Robot): Omit<Robot, "connectionProfileId"> {
    return { id, displayName, featureId };
}
