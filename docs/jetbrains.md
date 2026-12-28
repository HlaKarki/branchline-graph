# How close it is to JetBrains

The match needs the refs. A branch tip is a commit with a branch, or one with no child in the input. The names of its branches and tags decide which tip gets the first lane, and what colour that lane has. Without refs you still get a graph, but its lanes can be in another order and in other colours: in one small test history, a commit moves from column 0 to column 1.

The rows were compared with those of the compiled graph code in WebStorm 2026.3.0.1: the columns, the lines, the arrows and the colour numbers. With no filter, all of these were identical:

| History | Rows | Branch tips | Refs |
| --- | --- | --- | --- |
| Git | 83,404 | 1 | 1 branch and 1,021 tags |
| Git without its newest 5,000 commits | 78,404 | 519 | 494 branches and 494 tags |
| `small` in `loader/test/golden` | 13 | 6 | 7 branches and 1 tag |
| `long` in `loader/test/golden` | 268 | 6 | 6 branches and 5 tags |
| The Linux kernel | 1,531,081 | 1 | None |

Git and the Linux kernel show that the rows of a long real history match. With 1 tip each, they do not test the order of the tips. The shortened Git history tests that order and the colours that come from it. Its commits are real, but its branches are not: half of the tags were renamed to branches for the check. Its refs move a dot or a line to another column in 29,007 of the 78,404 rows. 26 of the 519 tips have no ref. The check numbered them by row, as this engine does, so it does not test their order.

The check has 2 more limits. It ran with long lines cut, as a new view has them. And the order of the refs did not come from compiled code: a few lines written for the check, after the JetBrains source, sorted the names and turned them into colour numbers.

Filtered views were compared too, on Git's history with its refs and on 20 generated histories of 5,000 commits. The filters were 4 sets of heads, matching that keeps 1 in 2, 1 in 20 or 1 in 200 commits, first parent, and all three together. `children` and `containingHeads` gave the same answers for 1,000 commits of each history. The views had these rows:

| Filter | Rows | Rows with other columns |
| --- | --- | --- |
| Heads | 510,260 | 0 |
| Matching | 101,719 | 269 |
| First parent | 71,606 | 0 |
| All three | 45,856 | 0 |

In every view, the number of rows, the width and the commit and head of each row were identical. So were the lines and dots, apart from the columns of the 269 rows. In 114 of those rows, a solid and a dashed line between the same 2 rows swap columns. In the other 155, parts move in other ways, and in 41 of them the dot moves too. All of this comes from ties in the JetBrains order, described below: where the 2 programs order 2 parts differently, WebStorm's own comparison has no order for them. These counts are from one run. WebStorm's code can place such parts differently in the next run, so the counts change.

The 2 limits above hold for filtered views as well. Both sides got the same heads and matching commits, so how the IDE finds those commits was not compared. Filtered views of the Linux kernel were not compared either.

These are the known differences:

**Branch tips with no ref.** JetBrains orders them by an internal number that is not in the input, and this engine orders them by row. If you pass no refs, or a commit with no child has no branch or tag, the lanes can be in another order than in the IDE, and in other colours, because a side lane gets its colour from its place in that order.

**Two parents that are both outside the input.** JetBrains can keep the 2 lines to them in another order. The lines look the same, so you see no difference.

**Ties in the JetBrains order.** JetBrains sorts the parts of a row with a comparison that sometimes has no defined order: 2 parts tie, or several form a cycle. This engine then uses one fixed order, so columns in that row, and in the rows next to it, can differ from the IDE. For a solid and a dashed line between the same 2 rows, its comparison puts the solid one on the left. With long lines cut and no filter, the share of rows where the comparison has no defined order is 3 of 10,000 (0.03%) in generated histories with many branches, none of 83,404 in Git's own history and none of 1,531,081 in the Linux kernel. When a matching filter keeps 1 in 2 commits of Git's history, it is 129 of 41,737 (0.3%).
