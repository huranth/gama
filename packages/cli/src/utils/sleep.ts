// SLEEP -----------------------------------------------------------------------

export { sleep } from "@huranth/gama-ai/utils/retry";

const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));

// sleep sync

export function sleepSync(ms: number): void {
	Atomics.wait(sleepBuffer, 0, 0, ms);
}
