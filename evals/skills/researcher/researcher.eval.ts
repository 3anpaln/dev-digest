import { describeSkill, runSkillCases } from "../../src/index.js";
import { cases } from "./researcher.cases.js";

describeSkill("researcher", () => runSkillCases("researcher", cases));
