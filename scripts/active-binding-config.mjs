// Offline configuration preflight only. No network, upload, or deployment.
// Pass a verified, 100%-active version snapshot from an authorized review session.
// Never log or commit returned configuration values.
export function preserveActiveVars(active, expectedSecretNames, expectedInfraNames, expectedVarNames) {
  const fail = () => { throw new Error('Active binding snapshot failed release preflight'); };
  const versions = active?.deployment?.versions?.filter(v => v.percentage > 0);
  const version = active?.version;
  if (versions?.length !== 1 || versions[0].percentage !== 100 ||
      !version?.id || versions[0].version_id !== version.id) fail();
  const bindings = version.resources?.bindings;
  if (!Array.isArray(bindings) || bindings.length !== 49) fail();
  const names = new Set(), vars = Object.create(null), secrets = [], infra = [];
  for (const binding of bindings) {
    const {name, type} = binding ?? {};
    if (typeof name !== 'string' || !/^[A-Z][A-Z0-9_]*$/.test(name) || names.has(name)) fail();
    names.add(name);
    if (type === 'plain_text') {
      if (typeof binding.text !== 'string') fail();
      vars[name] = binding.text;
    } else if (type === 'secret_text') {
      secrets.push(name); // Secret values never read, returned or copied.
    } else if (['ai','assets','service','ratelimit','d1'].includes(type)) {
      infra.push(`${name}:${type}`);
    } else fail();
  }
  const same = (a,b) => Array.isArray(b) && a.length === b.length &&
    [...a].sort().every((v,i) => v === [...b].sort()[i]);
  if (Object.keys(vars).length !== 32 || secrets.length !== 12 || infra.length !== 5 ||
      !same(secrets, expectedSecretNames) || !same(infra, expectedInfraNames) ||
      !same(Object.keys(vars), expectedVarNames) ||
      vars.BOR_VOICE_ENABLED !== 'false') fail();
  return {vars, secretNames: secrets.sort(), bindingCount: names.size};
}
