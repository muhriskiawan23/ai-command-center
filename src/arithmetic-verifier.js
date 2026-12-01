// Bounded, deterministic integer/rational arithmetic. No eval, I/O or user code.
const LIMIT = 10n ** 30n;
function gcd(a,b) { a=a<0n?-a:a; b=b<0n?-b:b; while(b) [a,b]=[b,a%b]; return a||1n; }
function rational(n,d=1n) {
  if(!d) throw Error("division by zero");
  if(d<0n){n=-n;d=-d;}
  const g=gcd(n,d); n/=g; d/=g;
  if(n>LIMIT||n<-LIMIT||d>LIMIT) throw Error("arithmetic bound");
  return {n,d};
}
export function calculateExpression(input) {
  if(typeof input!=="string"||input.length>180||!/^[0-9+\-*/×÷() \t]+$/.test(input)) return null;
  const tokens=input.replace(/×/g,"*").replace(/÷/g,"/").match(/\d+|[()+*/-]/g)||[];
  if(!tokens.length||tokens.length>64) return null;
  let i=0;
  function atom(depth) {
    if(depth>16) throw Error("nesting");
    const token=tokens[i++];
    if(token==="+"||token==="-"){const a=atom(depth+1);return rational(token==="-"?-a.n:a.n,a.d);}
    if(token==="("){const a=sum(depth+1);if(tokens[i++]!==")")throw Error("parenthesis");return a;}
    if(!/^\d{1,18}$/.test(token||"")) throw Error("operand");
    return rational(BigInt(token));
  }
  function product(depth) {
    let a=atom(depth);
    while(tokens[i]==="*"||tokens[i]==="/"){
      const op=tokens[i++], b=atom(depth);
      a=op==="*"?rational(a.n*b.n,a.d*b.d):rational(a.n*b.d,a.d*b.n);
    }
    return a;
  }
  function sum(depth) {
    let a=product(depth);
    while(tokens[i]==="+"||tokens[i]==="-"){
      const op=tokens[i++], b=product(depth);
      a=rational(a.n*b.d+(op==="+"?1n:-1n)*b.n*a.d,a.d*b.d);
    }
    return a;
  }
  try{
    const result=sum(0);
    if(i!==tokens.length)return null;
    return {numerator:String(result.n),denominator:String(result.d),display:result.d===1n?String(result.n):result.n+"/"+result.d};
  }catch{return null;}
}
// Only explicit arithmetic requests. Dates, localized thousands/decimal separators,
// word problems, currency conversion and arbitrary code are not silently interpreted.
export function routeArithmetic(message) {
  const m=/^(?:hitung(?:kan)?|calculate|compute|berapa(?:\s+hasil(?:nya)?)?)\s*[: ]\s*(.*?)\s*[?=]?\s*$/i.exec(String(message||"").trim());
  if(!m||!/[+*×÷/]/.test(m[1])&&!/\d\s*-\s*\d/.test(m[1]))return null;
  if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(m[1]) || /^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(m[1])) return null;
  const result=calculateExpression(m[1]);
  return result?{expression:m[1],...result}:null;
}
// Only validate complete, standalone equations in unambiguous integer notation.
// Do not treat arbitrary dates, prose, symbolic formulae or approximate decimals as errors.
export function inspectArithmeticClaims(answer) {
  const issues=[];let checked=0;let inCode=false;
  for(const line of String(answer||"").slice(0,24000).split("\n").slice(0,250)){
    if (/^\s*(?:`{3,}|~{3,})/.test(line)) { inCode=!inCode; continue; }
    if(inCode)continue;
    const m=/^\s*([0-9+\-*/×÷() \t]{1,180})\s*=\s*(-?\d{1,18})\s*$/.exec(line);
    if(!m||!/[+*×÷/]/.test(m[1])&&!/\d\s*-\s*\d/.test(m[1]))continue;
    if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(m[1].trim())) continue;
    const a=calculateExpression(m[1]);
    if(!a||a.denominator!=="1")continue;
    checked++;
    if(a.numerator!==String(BigInt(m[2])))issues.push({expression:m[1].trim(),claimed:m[2],expected:a.numerator});
    if(checked>=32)break;
  }
  return {checked,issues};
}
