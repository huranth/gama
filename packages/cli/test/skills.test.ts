// SKILLS ----------------------------------------------------------------------

import { homedir } from "os";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";
import type { ResourceDiagnostic } from "../src/core/diagnostics.ts";
import { createSyntheticSourceInfo } from "../src/core/origin.ts";
import {
	formatSkillsForPrompt,
	loadSkills,
	loadSkillsFromDir,
	type Skill,
} from "../src/core/skills.ts";

// CONSTANTS -------------------------------------------------------------------

const fixturesDir = resolve(__dirname, "fixtures/skills");
const collisionFixturesDir = resolve(__dirname, "fixtures/skills-collision");

// test skill

function createTestSkill(options: {
	name: string;
	description: string;
	filePath: string;
	baseDir: string;
	disableModelInvocation?: boolean;
	source?: string;
}): Skill {
	return {
		name: options.name,
		description: options.description,
		filePath: options.filePath,
		baseDir: options.baseDir,
		sourceInfo: createSyntheticSourceInfo(options.filePath, {
			source: options.source ?? "test",
		}),
		disableModelInvocation: options.disableModelInvocation ?? false,
	};
}

describe("skills", () => {
	describe("loadSkillsFromDir", () => {
		it("load a valid skill", () => {
			const { skills, diagnostics } = loadSkillsFromDir({
				dir: join(fixturesDir, "valid-skill"),
				source: "test",
			});

			expect(skills).toHaveLength(1);
			expect(skills[0].name).toBe("valid-skill");
			expect(skills[0].description).toBe(
				"A valid skill for testing purposes.",
			);
			expect(skills[0].sourceInfo.source).toBe("test");
			expect(diagnostics).toHaveLength(0);
		});

		it("allow names that don't match parent directory", () => {
			const { skills, diagnostics } = loadSkillsFromDir({
				dir: join(fixturesDir, "name-mismatch"),
				source: "test",
			});

			expect(skills).toHaveLength(1);
			expect(skills[0].name).toBe("different-name");
			expect(
				diagnostics.some((d: ResourceDiagnostic) =>
					d.message.includes("does not match parent directory"),
				),
			).toBe(false);
		});

		it("warn when name contains invalid characters", () => {
			const { skills, diagnostics } = loadSkillsFromDir({
				dir: join(fixturesDir, "invalid-name-chars"),
				source: "test",
			});

			expect(skills).toHaveLength(1);
			expect(
				diagnostics.some((d: ResourceDiagnostic) =>
					d.message.includes("Use lowercase, digits, hyphens"),
				),
			).toBe(true);
		});

		it("warn when name exceeds 64 characters", () => {
			const { skills, diagnostics } = loadSkillsFromDir({
				dir: join(fixturesDir, "long-name"),
				source: "test",
			});

			expect(skills).toHaveLength(1);
			expect(
				diagnostics.some((d: ResourceDiagnostic) =>
					d.message.includes("exceeds 64 characters"),
				),
			).toBe(true);
		});

		it("warn and skip skill when description is missing", () => {
			const { skills, diagnostics } = loadSkillsFromDir({
				dir: join(fixturesDir, "missing-description"),
				source: "test",
			});

			expect(skills).toHaveLength(0);
			expect(
				diagnostics.some((d: ResourceDiagnostic) =>
					d.message.includes("description is required"),
				),
			).toBe(true);
		});

		it("ignore unknown frontmatter fields", () => {
			const { skills, diagnostics } = loadSkillsFromDir({
				dir: join(fixturesDir, "unknown-field"),
				source: "test",
			});

			expect(skills).toHaveLength(1);
			expect(diagnostics).toHaveLength(0);
		});

		it("load nested skills recursively", () => {
			const { skills, diagnostics } = loadSkillsFromDir({
				dir: join(fixturesDir, "nested"),
				source: "test",
			});

			expect(skills).toHaveLength(1);
			expect(skills[0].name).toBe("child-skill");
			expect(diagnostics).toHaveLength(0);
		});

		it(
			"prefer a directory's root SKILL.md " + "over nested SKILL.md files",
			() => {
				const { skills, diagnostics } = loadSkillsFromDir({
					dir: join(fixturesDir, "root-skill-preferred"),
					source: "test",
				});

				expect(skills).toHaveLength(1);
				expect(skills[0].name).toBe("root-skill-preferred");
				expect(skills[0].description).toBe("Root skill should win.");
				expect(diagnostics).toHaveLength(0);
			},
		);

		it("skip files without frontmatter", () => {
			const { skills, diagnostics } = loadSkillsFromDir({
				dir: join(fixturesDir, "no-frontmatter"),
				source: "test",
			});

			expect(skills).toHaveLength(0);
			expect(
				diagnostics.some((d: ResourceDiagnostic) =>
					d.message.includes("description is required"),
				),
			).toBe(true);
		});

		it("warn and skip skill when YAML frontmatter is invalid", () => {
			const { skills, diagnostics } = loadSkillsFromDir({
				dir: join(fixturesDir, "invalid-yaml"),
				source: "test",
			});

			expect(skills).toHaveLength(0);
			expect(
				diagnostics.some((d: ResourceDiagnostic) =>
					d.message.includes("at line"),
				),
			).toBe(true);
		});

		it("preserve multiline descriptions from YAML", () => {
			const { skills, diagnostics } = loadSkillsFromDir({
				dir: join(fixturesDir, "long-desc"),
				source: "test",
			});

			expect(skills).toHaveLength(1);
			expect(skills[0].description).toContain("\n");
			expect(skills[0].description).toContain(
				"This is a multiline description.",
			);
			expect(diagnostics).toHaveLength(0);
		});

		it("warn when name contains consecutive hyphens", () => {
			const { skills, diagnostics } = loadSkillsFromDir({
				dir: join(fixturesDir, "consecutive-hyphens"),
				source: "test",
			});

			expect(skills).toHaveLength(1);
			expect(
				diagnostics.some((d: ResourceDiagnostic) =>
					d.message.includes("consecutive hyphens"),
				),
			).toBe(true);
		});

		it("load all skills from fixture directory", () => {
			const { skills } = loadSkillsFromDir({
				dir: fixturesDir,
				source: "test",
			});

			expect(skills.length).toBeGreaterThanOrEqual(6);
		});

		it("return empty for non-existent directory", () => {
			const { skills, diagnostics } = loadSkillsFromDir({
				dir: "/non/existent/path",
				source: "test",
			});

			expect(skills).toHaveLength(0);
			expect(diagnostics).toHaveLength(0);
		});

		it("use parent directory name when name not in frontmatter", () => {
			const { skills } = loadSkillsFromDir({
				dir: join(fixturesDir, "valid-skill"),
				source: "test",
			});

			expect(skills).toHaveLength(1);
			expect(skills[0].name).toBe("valid-skill");
		});

		it("parse disable-model-invocation frontmatter field", () => {
			const { skills, diagnostics } = loadSkillsFromDir({
				dir: join(fixturesDir, "no-model"),
				source: "test",
			});

			expect(skills).toHaveLength(1);
			expect(skills[0].name).toBe("no-model");
			expect(skills[0].disableModelInvocation).toBe(true);
			expect(
				diagnostics.some((d: ResourceDiagnostic) =>
					d.message.includes("unknown frontmatter field"),
				),
			).toBe(false);
		});

		it("default disableModelInvocation to false when not specified", () => {
			const { skills } = loadSkillsFromDir({
				dir: join(fixturesDir, "valid-skill"),
				source: "test",
			});

			expect(skills).toHaveLength(1);
			expect(skills[0].disableModelInvocation).toBe(false);
		});
	});

	describe("formatSkillsForPrompt", () => {
		it("return empty string for no skills", () => {
			const result = formatSkillsForPrompt([]);
			expect(result).toBe("");
		});

		it("format skills as XML", () => {
			const skills: Skill[] = [
				createTestSkill({
					name: "test-skill",
					description: "A test skill.",
					filePath: "/path/to/skill/SKILL.md",
					baseDir: "/path/to/skill",
				}),
			];

			const result = formatSkillsForPrompt(skills);

			expect(result).toContain("<available_skills>");
			expect(result).toContain("</available_skills>");
			expect(result).toContain("<skill>");
			expect(result).toContain("<name>test-skill</name>");
			expect(result).toContain("<description>A test skill.</description>");
			expect(result).toContain(
				"<location>/path/to/skill/SKILL.md</location>",
			);
		});

		it("include intro text before XML", () => {
			const skills: Skill[] = [
				createTestSkill({
					name: "test-skill",
					description: "A test skill.",
					filePath: "/path/to/skill/SKILL.md",
					baseDir: "/path/to/skill",
				}),
			];

			const result = formatSkillsForPrompt(skills);
			const xmlStart = result.indexOf("<available_skills>");
			const introText = result.substring(0, xmlStart);

			expect(introText).toContain("Skills add task-specific instructions");
			expect(introText).toContain(
				"Use the read tool to load a skill's file",
			);
		});

		it("escape XML special characters", () => {
			const skills: Skill[] = [
				createTestSkill({
					name: "test-skill",
					description: 'A skill with <special> & "characters".',
					filePath: "/path/to/skill/SKILL.md",
					baseDir: "/path/to/skill",
				}),
			];

			const result = formatSkillsForPrompt(skills);

			expect(result).toContain("&lt;special&gt;");
			expect(result).toContain("&amp;");
			expect(result).toContain("&quot;characters&quot;");
		});

		it("format multiple skills", () => {
			const skills: Skill[] = [
				createTestSkill({
					name: "skill-one",
					description: "First skill.",
					filePath: "/path/one/SKILL.md",
					baseDir: "/path/one",
				}),
				createTestSkill({
					name: "skill-two",
					description: "Second skill.",
					filePath: "/path/two/SKILL.md",
					baseDir: "/path/two",
				}),
			];

			const result = formatSkillsForPrompt(skills);

			expect(result).toContain("<name>skill-one</name>");
			expect(result).toContain("<name>skill-two</name>");
			expect((result.match(/<skill>/g) || []).length).toBe(2);
		});

		it("exclude skills with disableModelInvocation from prompt", () => {
			const skills: Skill[] = [
				createTestSkill({
					name: "visible-skill",
					description: "A visible skill.",
					filePath: "/path/visible/SKILL.md",
					baseDir: "/path/visible",
				}),
				createTestSkill({
					name: "hidden-skill",
					description: "A hidden skill.",
					filePath: "/path/hidden/SKILL.md",
					baseDir: "/path/hidden",
					disableModelInvocation: true,
				}),
			];

			const result = formatSkillsForPrompt(skills);

			expect(result).toContain("<name>visible-skill</name>");
			expect(result).not.toContain("<name>hidden-skill</name>");
			expect((result.match(/<skill>/g) || []).length).toBe(1);
		});

		it(
			"return empty string when all " + "skills have disableModelInvocation",
			() => {
				const skills: Skill[] = [
					createTestSkill({
						name: "hidden-skill",
						description: "A hidden skill.",
						filePath: "/path/hidden/SKILL.md",
						baseDir: "/path/hidden",
						disableModelInvocation: true,
					}),
				];

				const result = formatSkillsForPrompt(skills);
				expect(result).toBe("");
			},
		);
	});

	describe("loadSkills with options", () => {
		const emptyAgentDir = resolve(__dirname, "fixtures/empty-agent");
		const emptyCwd = resolve(__dirname, "fixtures/empty-cwd");

		it("load from explicit skillPaths", () => {
			const { skills, diagnostics } = loadSkills({
				agentDir: emptyAgentDir,
				cwd: emptyCwd,
				skillPaths: [join(fixturesDir, "valid-skill")],
				includeDefaults: true,
			});
			expect(skills).toHaveLength(1);
			expect(skills[0].sourceInfo.scope).toBe("temporary");
			expect(diagnostics).toHaveLength(0);
		});

		it("warn when skill path does not exist", () => {
			const { skills, diagnostics } = loadSkills({
				agentDir: emptyAgentDir,
				cwd: emptyCwd,
				skillPaths: ["/non/existent/path"],
				includeDefaults: true,
			});
			expect(skills).toHaveLength(0);
			expect(
				diagnostics.some((d: ResourceDiagnostic) =>
					d.message.includes("does not exist"),
				),
			).toBe(true);
		});

		it("expand ~ in skillPaths", () => {
			const homeSkillsDir = join(homedir(), ".gama/agent/skills");
			const { skills: withTilde } = loadSkills({
				agentDir: emptyAgentDir,
				cwd: emptyCwd,
				skillPaths: ["~/.gama/agent/skills"],
				includeDefaults: true,
			});
			const { skills: withoutTilde } = loadSkills({
				agentDir: emptyAgentDir,
				cwd: emptyCwd,
				skillPaths: [homeSkillsDir],
				includeDefaults: true,
			});
			expect(withTilde.length).toBe(withoutTilde.length);
		});
	});

	describe("collision handling", () => {
		it("detect name collisions and keep first skill", () => {
			const { skills, diagnostics } = loadSkills({
				agentDir: resolve(__dirname, "fixtures/empty-agent"),
				cwd: resolve(__dirname, "fixtures/empty-cwd"),
				skillPaths: [
					join(collisionFixturesDir, "first"),
					join(collisionFixturesDir, "second"),
				],
				includeDefaults: false,
			});

			expect(skills).toHaveLength(1);
			expect(skills[0].name).toBe("calendar");
			expect(skills[0].filePath).toContain("first");

			const collisions = diagnostics.filter((d) => d.type === "collision");
			expect(collisions).toHaveLength(1);
			expect(collisions[0].collision).toMatchObject({
				resourceType: "skill",
				name: "calendar",
			});
			expect(collisions[0].collision?.winnerPath).toContain("first");
			expect(collisions[0].collision?.loserPath).toContain("second");
		});
	});
});
