// Every GraphQL query of this plugin. Each has a name, a `$after` cursor where its list can have more pages,
// and at most 100 items per page, which is GitHub's limit.

// Bots are recognized by their account ID, because anybody can choose a similar name.
const ACTOR = '__typename login ... on Bot { databaseId }'

const PAGE = 'pageInfo { hasNextPage endCursor }'

// The counts come from GitHub, so that no list of checks has to be paged through for every open PR.
const SUMMARY = `
fragment Summary on PullRequest {
  number title url headRefOid headRefName baseRefName isDraft isCrossRepository isInMergeQueue mergeable reviewDecision updatedAt
  labels(first: 100) { pageInfo { hasNextPage } nodes { name } }
  autoMergeRequest { enabledAt enabledBy { ${ACTOR} } }
  statusCheckRollup { contexts {
    totalCount
    checkRunCountsByState { state count }
    statusContextCountsByState { state count }
  } }
}`

const REPO = 'repository(owner: $owner, name: $name)'
const MERGE_RULES = `${PAGE} nodes { parameters { ... on PullRequestParameters { allowedMergeMethods } } }`
const PR = `${REPO} { pullRequest(number: $number)`

export const OVERVIEW = `
query Overview($owner: String!, $name: String!, $size: Int!, $after: String) {
  rateLimit { limit remaining resetAt }
  ${REPO} {
    defaultBranchRef { name target { oid } }
    pullRequests(states: OPEN, first: $size, after: $after, orderBy: { field: CREATED_AT, direction: ASC }) {
      ${PAGE}
      nodes { ...Summary }
    }
  }
}${SUMMARY}`

export const PULL_REQUEST = `
query PullRequest($owner: String!, $name: String!, $number: Int!) {
  viewer { login }
  ${REPO} { viewerPermission defaultBranchRef { name } pullRequest(number: $number) {
    ...Summary
    state createdAt body changedFiles baseRefOid mergeStateStatus maintainerCanModify
    author { ${ACTOR} }
    headRepository { nameWithOwner viewerPermission }
    baseRef {
      target { oid }
      branchProtectionRule { requiresStrictStatusChecks }
      refUpdateRule { pattern requiredApprovingReviewCount requiredStatusCheckContexts }
      rules(first: 100) {
        ${PAGE}
        nodes {
          type
          repositoryRuleset { conditions { refName { include } } }
          parameters { ... on RequiredStatusChecksParameters { strictRequiredStatusChecksPolicy } }
        }
      }
    }
    timelineItems(last: 1, itemTypes: [READY_FOR_REVIEW_EVENT, REOPENED_EVENT]) {
      nodes { ... on ReadyForReviewEvent { createdAt } ... on ReopenedEvent { createdAt } }
    }
  } }
}${SUMMARY}`

// The PRs that have this branch as their head. Forks can use the same name.
export const PRS_OF_BRANCH = `
query PrsOfBranch($owner: String!, $name: String!, $branch: String!, $after: String) {
  ${REPO} { pullRequests(headRefName: $branch, first: 100, after: $after, orderBy: { field: CREATED_AT, direction: DESC }) {
    ${PAGE}
    nodes { number state isCrossRepository }
  } }
}`

export const CHECKS = `
query Checks($owner: String!, $name: String!, $number: Int!, $after: String) {
  ${PR} { statusCheckRollup { contexts(first: 100, after: $after) {
    ${PAGE}
    nodes {
      __typename
      ... on CheckRun {
        name status conclusion detailsUrl
        checkSuite { workflowRun { databaseId runAttempt workflow { name } } }
      }
      ... on StatusContext { context state targetUrl }
    }
  } } } }
}`

export const THREADS = `
query Threads($owner: String!, $name: String!, $number: Int!, $after: String) {
  ${PR} { reviewThreads(first: 100, after: $after) {
    ${PAGE}
    nodes { id isResolved path line comments(first: 1) { nodes { fullDatabaseId state } } }
  } } }
}`

const REVIEWER = `requestedReviewer {
  __typename
  ... on User { login }
  ... on Mannequin { login }
  ... on Bot { login databaseId }
  ... on Team { id combinedSlug }
  ... on EnterpriseTeam { id combinedSlug }
}`

export const REVIEW_REQUESTS = `
query ReviewRequests($owner: String!, $name: String!, $number: Int!, $after: String) {
  ${PR} { reviewRequests(first: 100, after: $after) { ${PAGE} nodes { ${REVIEWER} } } } }
}`

export const REVIEW_REQUEST_EVENTS = `
query ReviewRequestEvents($owner: String!, $name: String!, $number: Int!, $after: String) {
  ${PR} { timelineItems(first: 100, after: $after, itemTypes: [REVIEW_REQUESTED_EVENT]) {
    ${PAGE}
    nodes { ... on ReviewRequestedEvent { createdAt ${REVIEWER} } }
  } } }
}`

export const TEAM_MEMBERS = `
query TeamMembers($id: ID!, $after: String) {
  node(id: $id) { ... on Team { members(first: 100, after: $after) { ${PAGE} nodes { login } } } }
}`

export const REFERENCES = `
query References($owner: String!, $name: String!, $number: Int!, $after: String) {
  ${PR} { timelineItems(first: 100, after: $after, itemTypes: [CROSS_REFERENCED_EVENT]) {
    ${PAGE}
    nodes { ... on CrossReferencedEvent { source {
      __typename
      ... on PullRequest { number state title body author { ${ACTOR} } repository { nameWithOwner } }
    } } }
  } } }
}`

export const FRESHNESS = `
query Freshness($owner: String!, $name: String!, $number: Int!, $sha: String!) {
  ${PR} { headRefOid baseRef { compare(headRef: $sha) { behindBy } } } }
}`

export const PROFILE = `
query Profile($owner: String!, $name: String!) {
  viewer { login }
  ${REPO} {
    viewerPermission squashMergeAllowed rebaseMergeAllowed mergeCommitAllowed
    mergeQueue { id }
    defaultBranchRef { rules(first: 100) { ${MERGE_RULES} } }
    pullRequests(first: 20, orderBy: { field: CREATED_AT, direction: DESC }) { nodes {
      statusCheckRollup { contexts { totalCount } }
      reviews(last: 50) { nodes { author { ${ACTOR} } } }
    } }
    object(expression: "HEAD:.github/workflows") { ... on Tree { entries {
      name
      object { ... on Blob { text isTruncated } }
    } } }
  }
}`

// The pages of the rules after the first one.
export const BRANCH_RULES = `
query BranchRules($owner: String!, $name: String!, $after: String) {
  ${REPO} { defaultBranchRef { rules(first: 100, after: $after) { ${MERGE_RULES} } } }
}`

export const READ_FILE = `
query ReadFile($owner: String!, $name: String!, $expression: String!) {
  ${REPO} { object(expression: $expression) { __typename ... on Blob { text isTruncated } } }
}`

// Numbers only, so they need no variables.
export const merged = (prs: readonly number[]): string => `
query Merged($owner: String!, $name: String!) {
  ${REPO} { ${prs.map((pr) => `pr${pr}: issueOrPullRequest(number: ${pr}) { ... on PullRequest { state } }`).join('\n')} }
}`

export const MERGE_STATE = `
query MergeState($owner: String!, $name: String!, $number: Int!) {
  viewer { login }
  ${PR} { id state headRefOid isInMergeQueue autoMergeRequest { enabledAt enabledBy { login } } } }
}`

export const THREAD = `
query Thread($id: ID!) {
  node(id: $id) { ... on PullRequestReviewThread { isResolved pullRequest { number repository { nameWithOwner } } } }
}`

export const RESOLVE_THREAD = `
mutation ResolveThread($id: ID!) {
  resolveReviewThread(input: { threadId: $id }) { thread { isResolved } }
}`

export const DEQUEUE = `
mutation Dequeue($id: ID!) {
  dequeuePullRequest(input: { id: $id }) { clientMutationId }
}`
