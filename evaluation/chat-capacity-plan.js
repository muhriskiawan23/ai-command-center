// Offline capacity planning reference. All constraints must include worst-case
// costs for the entire turn (including retries), not just one model invocation.
// A pool must be prepartitioned from shared provider limits; never duplicate a
// provider's budget across tier pools. No runtime admission or deployment.
export function createProtectedPool({target, constraints}) {
  if(!Number.isSafeInteger(target)||target<0||!Array.isArray(constraints)||!constraints.length||constraints.some(c=>!Number.isSafeInteger(c.limit)||c.limit<0||!Number.isSafeInteger(c.perTurn)||c.perTurn<1))throw new RangeError("invalid capacity assumptions");
  const ceiling=Math.min(...constraints.map(c=>Math.floor(c.limit/c.perTurn)));
  const firstCapacity=Math.min(ceiling,target);
  const seen=new Set();
  let spent=0;
  return {
    ceiling,firstCapacity,shortfall:target-firstCapacity,meetsTarget:ceiling>=target,
    // This is an offline reference model, not a production authorization mechanism.
    admit(identity) {
      if(typeof identity!=="string"||!identity)throw new TypeError("invalid synthetic identity");
      const repeat=seen.has(identity);
      if(spent>=ceiling || (repeat && spent>=ceiling-Math.max(0,firstCapacity-seen.size)))return false;
      spent++;seen.add(identity);return true;
    },
    snapshot(){return {spent,firstServed:seen.size,protectedRemaining:Math.max(0,firstCapacity-seen.size),remaining:ceiling-spent};}
  };
}
