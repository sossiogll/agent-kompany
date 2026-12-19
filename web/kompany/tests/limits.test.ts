import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

import { LIMITS } from "../src/contract/limits";

const CONTRACT = join(import.meta.dirname, "../../../core/openapi.json");

it("counts up to the sizes of the contract", () => {
	const { Statute, Agent, Goal } = JSON.parse(readFileSync(CONTRACT, "utf8")).components.schemas;
	expect(LIMITS).toEqual({
		mission: Statute.properties.mission.maxLength,
		role: Agent.properties.role.maxLength,
		goals: Statute.properties.goals.maxItems,
		goalTitle: Goal.properties.title.maxLength,
		goalDescription: Goal.properties.description.maxLength
	});
});
