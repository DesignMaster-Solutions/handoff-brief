// Reads everything the Teamwork Graph knows about one person, as the user who runs the app.
// Curated queries for the typed traversals; two persisted Cypher queries (registered for this app; the traversal
// patterns are in README.md, "How the Teamwork Graph API is used") for what the catalog does not cover in one call.

export const QUERY_KEYS = {
  teammates: 'aeab7437-a8cb-462b-a126-3ea722937d97', // user -> team <- members
  ownedPagesCoauthors: 'fd3362ee-7b48-44ea-900c-75f424b8dbe4', // user -owns-> page <-contributed- users
};

const USER = '... on AtlassianUser { accountId name }';
const ITEM = `... on JiraWorkItem { id key summary dueAt webUrl status { name statusCategory { key } } reporter { ${USER} } }`;
const PAGE = '... on ConfluencePage { id title webUrl lastUpdatedAt }';
// shortcut: 4 pages x 25 rows per traversal (the comments read asks for every open item in one aliased query);
// past that the brief says it is cut, never a silently shorter list. Raise with a chunked perObject when someone hits it.
const PAGE_LIMIT = 4;
const ROW_CAP = PAGE_LIMIT * 25;

export const userAri = (accountId) => `ari:cloud:identity::user/${accountId}`;
const toUser = (u) => (u?.accountId ? { accountId: u.accountId, name: u.name ?? u.accountId } : null);

export function toItem(n) {
  return {
    id: n.id, key: n.key, summary: n.summary, dueAt: n.dueAt ?? null, webUrl: n.webUrl ?? null,
    status: { name: n.status?.name ?? '', statusCategory: (n.status?.statusCategory?.key ?? '').toUpperCase() },
    reporter: toUser(n.reporter),
  };
}

// Persisted query rows: one edge per row, one column per RETURN name.
export function rows(connection) {
  return (connection?.edges ?? []).map((e) => Object.fromEntries((e.node?.columns ?? []).map((c) => [c.key, c.value?.data ?? null])));
}

export function teamsFromRows(rowList) {
  const teams = new Map();
  for (const { t, m } of rowList) {
    if (!t?.id) continue;
    const team = teams.get(t.id) ?? { id: t.id, displayName: t.displayName, members: [] };
    const u = toUser(m);
    if (u && !team.members.some((x) => x.accountId === u.accountId)) team.members.push(u);
    teams.set(t.id, team);
  }
  return [...teams.values()];
}

export function createGraphClient(request) {
  async function gql(name, query, variables) {
    for (let attempt = 1; ; attempt += 1) {
      const { data, errors } = await request(`query dmsco_${name}${query}`, variables);
      if (!errors?.length) return data;
      const message = errors.map((e) => e.message).join('; ');
      // Preview API: the org permission check sometimes fails once and passes on the next call.
      if (attempt < 3 && /not permitted to query this organization/.test(message)) {
        console.warn(`Teamwork Graph ${name}: transient permission error, retry ${attempt}`);
        continue;
      }
      console.error(`Teamwork Graph ${name}: ${message}`);
      throw new Error(`Teamwork Graph ${name}: ${errors[0].message}`); // the rest only echoes the first through the schema
    }
  }

  async function paged(name, field, args, fragment, variables) {
    const out = [];
    let after = null;
    for (let i = 0; i < PAGE_LIMIT; i += 1) {
      const data = await gql(name, `(${args.decl}, $after: String) { ${field}(${args.call}, first: 25, after: $after) { edges { node { __typename ${fragment} } } pageInfo { hasNextPage endCursor } } }`,
        { ...variables, after });
      const conn = data[field];
      out.push(...(conn?.edges ?? []).map((e) => e.node).filter(Boolean));
      out.more = Boolean(conn?.pageInfo?.hasNextPage);
      if (!out.more) break;
      after = conn.pageInfo.endCursor;
    }
    return out;
  }

  async function custom(name, queryKey, queryParams) {
    const out = [];
    let after = null;
    for (let i = 0; i < PAGE_LIMIT; i += 1) {
      const data = await gql(name, `($k: String!, $p: CypherRequestParams, $after: String) { customQuery(queryKey: $k, queryParams: $p, first: 25, after: $after) {
        edges { node { columns { key value { __typename ... on CypherQueryResultNode { id data { __typename ${USER} ... on AtlassianTeam { id displayName } ${PAGE} } } } } } }
        pageInfo { hasNextPage endCursor } } }`, { k: queryKey, p: queryParams, after });
      out.push(...rows(data.customQuery));
      out.more = Boolean(data.customQuery?.pageInfo?.hasNextPage);
      if (!out.more) break;
      after = data.customQuery.pageInfo.endCursor;
    }
    return out;
  }

  // One request for many objects: GraphQL aliases, one curated field per id.
  async function perObject(name, field, ids, extraArgs, fragment) {
    if (ids.length === 0) return {};
    const decl = ids.map((_, i) => `$i${i}: ID!`).join(', ');
    const body = ids.map((_, i) => `o${i}: ${field}(id: $i${i}${extraArgs}, first: 25) { edges { node { __typename ${fragment} } } }`).join(' ');
    const data = await gql(name, `(${decl}) { ${body} }`, Object.fromEntries(ids.map((id, i) => [`i${i}`, id])));
    return Object.fromEntries(ids.map((id, i) => [id, (data[`o${i}`]?.edges ?? []).map((e) => e.node)]));
  }

  return {
    async personGraph(person) {
      const u = { u: userAri(person.accountId) };
      const user = { decl: '$u: ID!', call: 'userId: $u' };
      // Only the assigned work is required. Every other read adds evidence: when the preview API refuses one,
      // the brief still comes, with a warning, and never claims what it could not check.
      const warnings = [];
      const optional = (label, read, fallback = []) => read.catch((e) => { warnings.push(`${label}: ${e.message}`); return fallback; });
      const [assigned, content, teamRows, ownedRows, goals] = await Promise.all([
        paged('handoffAssignedWork', 'atlassianUserAssignedJiraWorkItems', user, ITEM, u),
        optional('Pages they created', paged('handoffCreatedContent', 'atlassianUserContent', { decl: '$u: ID!', call: 'userId: $u, roles: [CREATED], since: "P365D"' }, PAGE, u)),
        optional('Teams', custom('handoffTeammates', QUERY_KEYS.teammates, { userId: u.u })),
        optional('Pages they own', custom('handoffOwnedPages', QUERY_KEYS.ownedPagesCoauthors, { userId: u.u })),
        optional('Goals and projects', paged('handoffGoals', 'atlassianUserGoalsAndProjects', { decl: '$u: ID!', call: 'userId: $u, roles: [OWNS, CONTRIBUTES]' },
          '... on AtlassianGoal { id name url } ... on AtlassianProject { id name url }', u)),
      ]);

      const cut = { 'Assigned work': assigned, 'Pages they created': content, Teams: teamRows, 'Pages they own': ownedRows, 'Goals and projects': goals };
      for (const [label, list] of Object.entries(cut)) {
        if (list.more) warnings.push(`${label}: more than ${ROW_CAP} found, only the first ${ROW_CAP} are in this brief`);
      }

      const workItems = assigned.filter((n) => n.__typename === 'JiraWorkItem').map(toItem);
      const open = workItems.filter((i) => i.status.statusCategory !== 'DONE');
      const commentsRaw = await optional('Comments', perObject('handoffComments', 'jiraWorkItemComments', open.map((i) => i.id), ', since: "P180D"',
        `... on JiraWorkItemComment { author { ${USER} } }`), null);
      const comments = commentsRaw && Object.fromEntries(Object.entries(commentsRaw).map(([id, list]) => [id, list.map((c) => ({ author: toUser(c.author) }))]));

      const full = open.filter((i) => commentsRaw?.[i.id].length >= 25).map((i) => i.key);
      if (full.length) warnings.push(`Comments: only the first 25 were read on ${full.join(', ')}, so the suggested owner there may miss someone`);

      // Pages: created (curated) plus owned (persisted), with co-authors from the owned traversal or the curated field.
      const pages = new Map();
      for (const n of content.filter((x) => x.__typename === 'ConfluencePage')) pages.set(n.id, { ...n, contributors: [] });
      for (const { p, c } of ownedRows) {
        if (!p?.id) continue;
        const page = pages.get(p.id) ?? { ...p, contributors: [] };
        const cu = toUser(c);
        if (cu && !page.contributors.some((x) => x.accountId === cu.accountId)) page.contributors.push(cu);
        page.fromOwned = true;
        pages.set(p.id, page);
      }
      const missing = [...pages.values()].filter((p) => !p.fromOwned).map((p) => p.id);
      const contributors = await optional('Page co-authors', perObject('handoffPageContributors', 'confluencePageContributors', missing, '', USER), null);
      for (const id of missing) pages.get(id).contributors = contributors && contributors[id].map(toUser).filter(Boolean);

      return {
        person,
        workItems,
        comments,
        pages: [...pages.values()].map(({ fromOwned, ...p }) => p),
        teams: teamsFromRows(teamRows),
        goals: goals.filter((g) => g.id).map((g) => ({ id: g.id, name: g.name, url: g.url ?? null, __typename: g.__typename })),
        warnings,
      };
    },
  };
}
