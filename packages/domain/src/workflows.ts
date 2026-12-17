import { Schema } from "effect";

export const WorkflowFile = Schema.String.check(
  Schema.isPattern(/^[\w-][\w.-]*\.ya?ml$/u),
);
export const WorkflowSelection = Schema.Struct({
  verify: Schema.NonEmptyArray(WorkflowFile),
});
