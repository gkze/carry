const limit = 3;

const pattern = /(?:^|[\s(])#(?<id>[1-9]\d{0,9})\b/gu;

/** Local references in upstream subjects, newest first. */
export const linkedIssues = (subjects: readonly string[]) =>
  [
    ...new Set(
      subjects.flatMap((subject) =>
        [...subject.matchAll(pattern)].flatMap((match) => {
          const id = match.groups?.["id"];
          return id === undefined ? [] : [id];
        }),
      ),
    ),
  ].slice(0, limit);
