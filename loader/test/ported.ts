/** The commit of JetBrains intellij-community that every ported file comes from. */
export const PORTED_COMMIT = 'e1b5653ac017b94f518479abd5c943349709fc6b'

interface PortedFile {
  /** The distinct notices of the original files, in the order of `sources`. */
  notices: string[]
  /** The original paths, as the header prints them. */
  sources: string
}

const short = (lastYear: number): string => `Copyright 2000-${lastYear} JetBrains s.r.o.`
const full = (lastYear: number): string =>
  `${short(lastYear)} and contributors. Use of this source code is governed by the Apache 2.0 license.`

const GRAPH = 'platform/vcs-log/graph/src/com/intellij/vcs/log/graph'
const GRAPH_TESTS = 'platform/vcs-log/graph/test/com/intellij/vcs/log/graph'

export const PORTED_FILES: Record<string, PortedFile> = {
  'bench/baseline.test.ts': {
    notices: [full(2022), short(2016), short(2014)],
    sources: `${GRAPH_TESTS}/{GraphStrUtils.java,impl/permanent/{GraphBuilderTest.kt,GraphLayoutBuilderTest.java}}`,
  },
  'bench/baseline.ts': {
    notices: [full(2024)],
    sources: `${GRAPH}/impl/permanent/{PermanentLinearGraphBuilder.java,GraphLayoutBuilder.kt,DuplicateParentFixer.java}`,
  },
  'core/build.blood': {
    notices: [full(2024)],
    sources: `${GRAPH}/impl/permanent/{PermanentLinearGraphBuilder,PermanentLinearGraphImpl,DuplicateParentFixer}.java`,
  },
  'core/color.blood': {
    notices: [full(2023), full(2024)],
    sources: `platform/vcs-log/impl/src/com/intellij/vcs/log/graph/GraphColorManagerImpl.kt and ${GRAPH}/impl/{print/GraphColorGetterByHead.kt,facade/PrintElementPresentationManagerImpl.kt}`,
  },
  'core/filter.blood': {
    notices: [full(2024), full(2023)],
    sources: `${GRAPH}/impl/facade/{FirstParentController,ReachableNodes}.kt`,
  },
  'core/layout.blood': {
    notices: [full(2024)],
    sources: `${GRAPH}/{impl/permanent/{GraphLayoutBuilder,GraphLayoutImpl}.kt,utils/{DfsUtil.kt,LinearGraphUtils.java}}`,
  },
  'core/matching.blood': {
    notices: [short(2014)],
    sources: `${GRAPH}/collapsing/DottedFilterEdgesGenerator.kt`,
  },
  'core/questions.blood': {
    notices: [full(2023), full(2024)],
    sources: `${GRAPH}/impl/facade/{ReachableNodes,PermanentGraphImpl}.kt`,
  },
  'core/refs.blood': {
    notices: [full(2023), full(2025), full(2024), full(2022)],
    sources:
      'plugins/git4idea/backend/src/{log/GitRefManager.kt,history/GitLogUtil.java}, platform/vcs-log/impl/src/com/intellij/vcs/log/graph/HeadCommitsComparator.java and platform/util/base/src/com/intellij/openapi/util/text/NaturalComparator.java',
  },
  'core/rows.blood': {
    notices: [full(2024)],
    sources: `${GRAPH}/impl/print/{EdgesInRowGenerator.java,GraphElementComparatorByLayoutIndex.java,PrintElementGeneratorImpl.kt,elements/{EdgePrintElementImpl.kt,TerminalEdgePrintElement.java}}`,
  },
  'fixtures/edges_in_row_tests.blood': {
    notices: [full(2022), short(2014)],
    sources: `${GRAPH_TESTS}/{GraphStrUtils,impl/print/EdgesInRowTest}.java`,
  },
  'fixtures/element_tests.blood': {
    notices: [full(2024)],
    sources: `${GRAPH_TESTS}/impl/print/PrintElementGeneratorTest.kt`,
  },
  'fixtures/filter_tests.blood': {
    notices: [full(2024), short(2016)],
    sources: `${GRAPH_TESTS}/impl/{facade/FirstParentTest.kt,DottedFilterEdgesGeneratorTest.kt}`,
  },
  'fixtures/graph_builder_tests.blood': {
    notices: [short(2016)],
    sources: `${GRAPH_TESTS}/impl/permanent/GraphBuilderTest.kt`,
  },
  'fixtures/layout_tests.blood': {
    notices: [full(2022), short(2014), full(2024)],
    sources: `${GRAPH_TESTS}/{GraphStrUtils.java,impl/permanent/{GraphLayoutBuilderTest.java,GraphLayoutBuilderHeadOrderTest.kt}}`,
  },
  'fixtures/questions_tests.blood': {
    notices: [short(2014)],
    sources: `${GRAPH_TESTS}/impl/permanent/ContainingBranchesTest.java`,
  },
  'fixtures/text.blood': {
    notices: [full(2024), full(2022)],
    sources: `${GRAPH_TESTS}/{StrUtils.kt,GraphStrUtils.java,parser/{CommitParser,LinearGraphParser,EdgeNodeCharConverter}.java}`,
  },
  'loader/src/color.ts': {
    notices: [full(2024)],
    sources: 'platform/vcs-log/impl/shared/src/com/intellij/vcs/log/graph/DefaultColorGenerator.kt',
  },
  'loader/src/width.ts': {
    notices: [full(2024)],
    sources: `${GRAPH}/impl/print/PrintElementGeneratorImpl.kt`,
  },
}
