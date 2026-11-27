import { findOffset } from "picture_match";

type MatchRequest = {
    id: number;
    buf0: ArrayBuffer;
    w0: number;
    h0: number;
    buf1: ArrayBuffer;
    w1: number;
    h1: number;
};

self.onmessage = async (e: MessageEvent<MatchRequest>) => {
    const msg = e.data;
    try {
        const res = await findOffset(
            {
                data: new Uint8ClampedArray(msg.buf0),
                width: msg.w0,
                height: msg.h0,
            } as unknown as ImageData,
            {
                data: new Uint8ClampedArray(msg.buf1),
                width: msg.w1,
                height: msg.h1,
            } as unknown as ImageData,
        );
        self.postMessage({ id: msg.id, ok: true, dx: res.dx, dy: res.dy });
    } catch (err) {
        self.postMessage({
            id: msg.id,
            ok: false,
            dx: 0,
            dy: 0,
            error: String(err),
        });
    }
};
