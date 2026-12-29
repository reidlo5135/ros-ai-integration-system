import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

/** The server during development. A build is served by the server itself (RAIS_WEB_DIR). */
const server = process.env.RAIS_SERVER_URL ?? "http://127.0.0.1:3000";

export default defineConfig({
    plugins: [react()],
    server: {
        proxy: {
            "/api": server,
            "/internal": server,
            "/ws": { target: server, ws: true },
        },
    },
    build: {
        target: "es2023",
        // three.js alone is larger than the default limit; it has a chunk of its own.
        chunkSizeWarningLimit: 900,
        rolldownOptions: {
            output: {
                codeSplitting: {
                    groups: [
                        { name: "three", test: /node_modules[\\/](three|urdf-loader)[\\/]/ },
                        { name: "vendor", test: /node_modules[\\/]/ },
                    ],
                },
            },
        },
    },
    test: {
        environment: "jsdom",
        include: ["test/**/*.test.{ts,tsx}"],
        setupFiles: ["test/setup.ts"],
        restoreMocks: true,
        unstubGlobals: true,
    },
});
