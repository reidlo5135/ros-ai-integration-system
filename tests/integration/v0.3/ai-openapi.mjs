import { readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { AI_HTTP_ROUTES, ApiErrorSchema } from "@rais/contracts";

const output = new URL("../../../services/ai/rais_ai/openapi.json", import.meta.url);
const schemas = {};

function component(name, schema, io) {
    const { $schema, ...definition } = z.toJSONSchema(schema, { io });
    // Keep Zod's recursive JSON value definitions under their component, not the document root.
    schemas[name] = JSON.parse(
        JSON.stringify(definition, (key, value) =>
            key === "$ref" && value.startsWith("#/$defs/")
                ? `#/components/schemas/${name}${value.slice(1)}`
                : value,
        ),
    );
    return { "application/json": { schema: { $ref: `#/components/schemas/${name}` } } };
}

const error = component("ApiError", ApiErrorSchema, "output");
const paths = Object.fromEntries(
    Object.entries(AI_HTTP_ROUTES).map(([operationId, route]) => {
        const operation = {
            operationId,
            responses: {
                [route.status]: {
                    description: "Successful result",
                    content: component(`${operationId}Result`, route.response, "output"),
                },
                default: { description: "Structured API error", content: error },
            },
        };
        if ("body" in route.request.shape) {
            operation.requestBody = {
                required: true,
                content: component(`${operationId}Input`, route.request.shape.body, "input"),
            };
        }
        return [route.path, { [route.method.toLowerCase()]: operation }];
    }),
);

const document =
    JSON.stringify(
        {
            openapi: "3.1.0",
            info: { title: "RAIS internal AI service", version: "0.3.0" },
            paths,
            components: { schemas },
        },
        null,
        2,
    ) + "\n";

if (process.argv.includes("--check")) {
    if (readFileSync(output, "utf8") !== document)
        throw new Error("Regenerate services/ai/rais_ai/openapi.json");
} else {
    writeFileSync(output, document);
}
