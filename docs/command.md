# The `branchline-graph` command

Run these in a Git repository:

```sh
git for-each-ref --format='%(if)%(*objectname)%(then)%(*objectname)%(else)%(objectname)%(end) %(refname)' > refs.txt
git log --all --date-order --no-show-signature --format='%H %ct %P' | branchline-graph draw --refs refs.txt
```

An annotated tag is an object of its own, so the first command writes the commit that the tag points at. The graph knows only commits, and ignores a ref to anything else.

`--no-show-signature` keeps the text of signatures out of the output. Git adds it when `log.showSignature` is on in your settings.

If you made commits on a detached HEAD, the first command gives them no name and no colour. Add HEAD to the file with `echo "$(git rev-parse HEAD) HEAD" >> refs.txt`.

You can load part of a history. The last commit then draws no line to a parent outside the input, so `git log -n 60 --date-order --no-show-signature --format='%H %ct %P' | branchline-graph draw` ends as if its last commit were a root.

| Flag | What it does |
| --- | --- |
| `--refs <file>` | Shows branch and tag names, and uses them to order and colour the lanes |
| `--branch <name>` | Shows only the commits that a branch or tag contains. It needs `--refs`, and you can repeat it |
| `--matching <file>` | Shows only the commits that the file lists |
| `--first-parent` | Follows only the first parent of each commit, which hides the commits that merges brought in |
| `--max-count <n>` | Prints only the first n commits that the filters keep. The whole input still loads |
| `--color auto\|always\|never` | `auto` is the default |
| `--help` | Shows the flags and the Git commands |
| `--version` | Shows the version |

`--branch`, `--matching` and `--first-parent` are filters, and they combine. With `--branch` and `--first-parent`, the walk along first parents starts at the branches that you name. `--matching` then keeps only the commits that the file lists. A commit keeps its colour when you filter.

`--branch` takes a full ref name, a local branch, a remote branch such as `origin/main`, or a tag, and tries them in that order. `HEAD` works when the refs file has a HEAD line. With more than one `--branch`, you see what any of them contains.

With `--first-parent` and no `--branch`, a merged branch that the refs file still names keeps its commits. If the first parent of a commit is not in the input, `--first-parent` follows the next parent that is.

To show the result of a search, write the matching file with Git and pass it to `--matching`:

```sh
git log --all --no-show-signature --format=%H --author='Jane Doe' > found.txt
git log --all --date-order --no-show-signature --format='%H %ct %P' | branchline-graph draw --matching found.txt
```

A solid line leads from a commit to its parent. A dashed line leads from a commit to an older one that it comes from through hidden commits. Only `--matching` makes dashed lines, and not every such pair of commits gets one.

`draw` writes a line to standard error when commits of the matching file are not in the log, and when no commit passes the filters. It still exits with code 0.

`--color auto` colours a terminal that has 256 colours or more, unless `NO_COLOR` is set. It ignores `FORCE_COLOR`, so use `--color always` to colour a pipe.

`draw` stops at a row that is more than 2,000 columns wide, because the text of such a row takes too much memory. It exits with code 1, and the message names the `--max-count` that draws the rows above it. The widest row of the Linux kernel has 536 columns. The library has no such limit.

| Glyph | Meaning |
| --- | --- |
| `●` | A commit |
| `○` | A line ends here, because the parent is not in the input |
| `│` | A line |
| `╲` `╱` | A line that moves to another column |
| `├` `┤` `┬` `┴` `╭` `╮` `╰` `╯` `─` | Lines that split or join |
| `┼` | Two lines that cross, or a line that splits or joins on both sides, as in `╭─┼─┬─╮` |
| `↓` `↑` | A long line is cut here, and continues at the other arrow |
| `▼` `▲` | An arrow on a long line that is not cut. The command cuts long lines, so it never prints these |
| `┆` `┄` `⋱` `⋰` | A dashed line that goes down, across or to another column |
| `⇣` `⇡` | A long dashed line is cut here, and continues at the other arrow |
