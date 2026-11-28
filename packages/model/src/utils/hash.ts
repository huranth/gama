// HASH ------------------------------------------------------------------------

const SEED1 = 0xdeadbeef;

const SEED2 = 0x41c6ce57;

const PRIME1 = 2654435761;

const PRIME2 = 1597334677;

const PRIME3 = 2246822507;

const PRIME4 = 3266489909;

// short hash

export function shortHash(str: string): string {
	let h1 = SEED1;
	let h2 = SEED2;

	for (let i = 0; i < str.length; i++) {
		const ch = str.charCodeAt(i);
		h1 = Math.imul(h1 ^ ch, PRIME1);
		h2 = Math.imul(h2 ^ ch, PRIME2);
	}

	const mixedH1 = Math.imul(h1 ^ (h1 >>> 16), PRIME3);
	const mixedH2 = Math.imul(h2 ^ (h2 >>> 13), PRIME4);
	h1 = mixedH1 ^ mixedH2;

	const mixedH2Next = Math.imul(h2 ^ (h2 >>> 16), PRIME3);
	const mixedH1Next = Math.imul(h1 ^ (h1 >>> 13), PRIME4);
	h2 = mixedH2Next ^ mixedH1Next;

	return (h2 >>> 0).toString(36) + (h1 >>> 0).toString(36);
}
