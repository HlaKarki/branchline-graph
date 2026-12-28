# How close it is to JetBrains

The match needs the refs. A branch tip is a commit with a branch, or one with no child in the input. The names of its branches and tags decide which tip gets the first lane, and what colour that lane has. Without refs you still get a graph, but its lanes can be in another order and in other colours: in one small test history, a commit moves from column 0 to column 1.

The rows were compared with those of the compiled graph code in WebStorm 2026.3.0.1: the columns, the lines, the arrows and the colour numbers. All of these were identical:

| History | Rows | Branch tips | Refs |
| --- | --- | --- | --- |
| Git | 83,404 | 1 | 1 branch and 1,021 tags |
| Git without its newest 5,000 commits | 78,404 | 519 | 494 branches and 494 tags |
| `small` in `loader/test/golden` | 13 | 6 | 7 branches and 1 tag |
| `long` in `loader/test/golden` | 268 | 6 | 6 branches and 5 tags |
| The Linux kernel | 1,531,081 | 1 | None |

Git and the Linux kernel show that the rows of a long real history match. With 1 tip each, they do not test the order of the tips. The shortened Git history tests that order and the colours that come from it. Its commits are real, but its branches are not: half of the tags were renamed to branches for the check. Its refs move a dot or a line to another column in 29,007 of the 78,404 rows. 26 of the 519 tips have no ref. The check numbered them by row, as this engine does, so it does not test their order.

The check has 2 more limits. It ran with long lines cut, as a new view has them. And the order of the refs did not come from compiled code: a few lines written for the check, after the JetBrains source, sorted the names and turned them into colour numbers.

These are the known differences:

**Branch tips with no ref.** JetBrains orders them by an internal number that is not in the input, and this engine orders them by row. If you pass no refs, or a commit with no child has no branch or tag, the lanes can be in another order than in the IDE, and in other colours, because a side lane gets its colour from its place in that order.

**Two parents that are both outside the input.** JetBrains can keep the 2 lines to them in another order. The lines look the same, so you see no difference.

**Ties in the JetBrains order.** JetBrains sorts the parts of a row with a comparison that sometimes has no defined order: two parts tie, or three parts form a cycle. This engine then uses one fixed order, so the columns of that row can differ from the IDE. With long lines cut, it happened in 3 of 10,000 rows (0.03%) of generated histories with many branches, in none of the 83,404 rows of Git's own history, and in none of the 1,531,081 rows of the Linux kernel.
