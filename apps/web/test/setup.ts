import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

/** What jsdom leaves out. Nothing here draws: how it looks was checked in a real browser. */
class FakeResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
}
globalThis.ResizeObserver = FakeResizeObserver;
globalThis.Path2D = class {
    moveTo() {}
    lineTo() {}
    rect() {}
    arc() {}
    addPath() {}
} as unknown as typeof Path2D;
window.matchMedia = (media) =>
    ({ media, matches: false, addEventListener() {}, removeEventListener() {} }) as never;

const context = new Proxy({} as Record<string | symbol, unknown>, {
    get: (target, name) =>
        name in target ? target[name] : () => ({ width: 10 }) /* measureText */,
});
HTMLCanvasElement.prototype.getContext = ((type: string) =>
    type === "2d" ? context : null) as never;
Element.prototype.setPointerCapture = () => {};

afterEach(cleanup);
