type Scope = {
  kind: 'object' | 'array';
  state: 'start' | 'key' | 'colon' | 'value' | 'delimiter';
  names: Set<string>;
  member?: string;
  roomList?: boolean;
  room?: { quantity: string | null };
};

function invalidJson(): never {
  throw new SyntaxError('Invalid JSON');
}

/** Walk the JSON grammar without materializing any numeric values. */
export function scanJsonMembers(json: string, identityNames: readonly string[]) {
  // eslint-disable-next-line no-control-regex -- JSON strings exclude unescaped U+0000 through U+001F.
  const token = /[ \t\r\n]+|[{}[\],:]|("(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*")|(-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)|true|false|null/y;
  const scopes: Scope[] = [];
  const identity = new Map<string, string | null>();
  const rooms: { quantity: string | null }[] = [];
  let rootSeen = false;
  let duplicateMembers = false;

  while (token.lastIndex < json.length) {
    const match = token.exec(json);
    if (!match) invalidJson();
    const [value, quoted, numeric] = match;
    if (/^[ \t\r\n]/.test(value)) continue;
    const scope = scopes[scopes.length - 1];

    if (scope) {
      const closing = scope.kind === 'object' ? '}' : ']';
      if ((scope.state === 'start' || scope.state === 'delimiter') && value === closing) {
        scopes.pop();
        continue;
      }
      if (scope.state === 'delimiter') {
        if (value !== ',') invalidJson();
        scope.state = scope.kind === 'object' ? 'key' : 'value';
        continue;
      }
      if (scope.state === 'colon') {
        if (value !== ':') invalidJson();
        scope.state = 'value';
        continue;
      }
      if (scope.kind === 'object' && (scope.state === 'start' || scope.state === 'key')) {
        if (!quoted) invalidJson();
        const name = JSON.parse(quoted) as string;
        if (scope.names.has(name)) duplicateMembers = true;
        scope.names.add(name);
        scope.member = name;
        scope.state = 'colon';
        continue;
      }
      scope.state = 'delimiter';
    } else {
      if (rootSeen) invalidJson();
      rootSeen = true;
    }

    if (!quoted && !numeric && !['{', '[', 'true', 'false', 'null'].includes(value)) invalidJson();

    const rootMember = scopes.length === 1 && scope?.kind === 'object' ? scope.member : undefined;
    if (rootMember !== undefined && identityNames.includes(rootMember)) {
      // Phase 8G.3 accepted only strings for these fields and used the last member.
      identity.set(rootMember, quoted ? JSON.parse(quoted) as string : null);
    }
    if (scope?.room && scope.member === 'quantity') scope.room.quantity = numeric ?? null;

    if (value === '{') {
      const room = scope?.roomList ? { quantity: null } : undefined;
      if (room) rooms.push(room);
      scopes.push({ kind: 'object', state: 'start', names: new Set(), room });
    } else if (value === '[') {
      scopes.push({ kind: 'array', state: 'start', names: new Set(), roomList: rootMember === 'rooms' });
    }
  }

  if (!rootSeen || scopes.length) invalidJson();
  return { duplicateMembers, identity: Object.fromEntries(identity), rooms };
}
