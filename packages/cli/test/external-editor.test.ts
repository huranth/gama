// EXTERNAL EDITOR -------------------------------------------------------------

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
	type ExternalEditorResult,
	editInExternalEditor,
	parseEditorCommand,
} from "../src/term/editor.ts";

// CONSTANTS -------------------------------------------------------------------

const editorFixturePath = fileURLToPath(
	new URL("./fixtures/fake-external-editor.mjs", import.meta.url),
);

// TYPES -----------------------------------------------------------------------

interface EditorCapture {
	filePath: string;
	content: string;
	entries: string[];
	directoryMode: number;
	fileMode: number;
}

// fixture flag

type EditorFixtureFlag = "--fail" | "--empty";

const hangingEditor = `"${process.execPath}" -e "setInterval(() => {}, 1000)"`;

// editor command

function editorCommand(
	capturePath: string,
	fixtureFlag?: EditorFixtureFlag,
): string {
	return (
		`"${process.execPath}" "${editorFixturePath}" "${capturePath}"` +
		`${fixtureFlag ? ` ${fixtureFlag}` : ""}`
	);
}

// external editor

async function runExternalEditor(fixtureFlag?: EditorFixtureFlag): Promise<{
	result: ExternalEditorResult;
	capture: EditorCapture;
}> {
	const testDirectory = mkdtempSync(
		join(tmpdir(), "gama-external-editor-test-"),
	);
	const capturePath = join(testDirectory, "capture.json");
	try {
		const result = await editInExternalEditor({
			command: editorCommand(capturePath, fixtureFlag),
			content: "original",
		});
		const capture = JSON.parse(
			readFileSync(capturePath, "utf-8"),
		) as EditorCapture;
		return { result, capture };
	} finally {
		rmSync(testDirectory, { recursive: true, force: true });
	}
}

describe("editInExternalEditor", () => {
	it("edits a prompt inside a private temporary directory", async () => {
		const { result, capture } = await runExternalEditor();
		const directory = dirname(capture.filePath);

		expect(result).toEqual({ status: "complete", content: "edited" });
		expect(dirname(directory)).toBe(tmpdir());
		expect(basename(directory)).toMatch(/^gama-editor-.+$/);
		expect(basename(capture.filePath)).toBe("prompt.md");
		expect(capture.entries).toEqual(["prompt.md"]);
		expect(capture.content).toBe("original");
		if (process.platform !== "win32") {
			expect(capture.directoryMode & 0o077).toBe(0);
			expect(capture.fileMode & 0o077).toBe(0);
		}
		expect(existsSync(directory)).toBe(false);
	});

	it("stops waiting when the editor hangs", async () => {
		const result = await editInExternalEditor({
			command: hangingEditor,
			content: "original",
			timeoutMs: 300,
		});

		expect(result).toEqual({ status: "failed", reason: "timeout" });
	});

	it("stops waiting when the caller aborts", async () => {
		const controller = new AbortController();
		setTimeout(() => controller.abort(), 300);
		const result = await editInExternalEditor({
			command: hangingEditor,
			content: "original",
			signal: controller.signal,
		});

		expect(result).toEqual({ status: "failed", reason: "aborted" });
	});

	it(
		"keeps the original content when " + "the editor exits unsuccessfully",
		async () => {
			const { result, capture } = await runExternalEditor("--fail");

			expect(result).toEqual({ status: "failed" });
			expect(existsSync(dirname(capture.filePath))).toBe(false);
		},
	);
	it("returns empty content when the editor clears the prompt", async () => {
		const { result } = await runExternalEditor("--empty");

		expect(result).toEqual({ status: "complete", content: "" });
	});

	it("runs an editor whose path and arguments contain spaces", async () => {
		const spacedDirectory = mkdtempSync(
			join(tmpdir(), "gama editor with spaces-"),
		);
		try {
			const capturePath = join(spacedDirectory, "capture file.json");
			const result = await editInExternalEditor({
				command:
					`"${process.execPath}" "${editorFixturePath}" ` +
					`"${capturePath}"`,
				content: "original",
			});
			const capture = JSON.parse(
				readFileSync(capturePath, "utf-8"),
			) as EditorCapture;

			expect(result).toEqual({ status: "complete", content: "edited" });
			expect(capture.content).toBe("original");
		} finally {
			rmSync(spacedDirectory, { recursive: true, force: true });
		}
	});

	it("fails without launching when the command is empty", async () => {
		await expect(
			editInExternalEditor({ command: "   ", content: "original" }),
		).resolves.toEqual({
			status: "failed",
		});
	});
});

describe("parseEditorCommand", () => {
	it("splits unquoted commands on whitespace", () => {
		expect(parseEditorCommand("code --wait  --new-window")).toEqual([
			"code",
			"--wait",
			"--new-window",
		]);
	});

	it("keeps quoted segments containing spaces together", () => {
		expect(
			parseEditorCommand(
				`"C:\\Program Files\\Editor\\editor.exe" --flag 'single quoted' ""`,
			),
		).toEqual([
			"C:\\Program Files\\Editor\\editor.exe",
			"--flag",
			"single quoted",
			"",
		]);
	});

	it("returns no tokens for blank commands", () => {
		expect(parseEditorCommand("  ")).toEqual([]);
	});
});
