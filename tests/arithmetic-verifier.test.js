import test from "node:test";
import assert from "node:assert/strict";
import { calculateExpression, routeArithmetic, inspectArithmeticClaims } from "../src/arithmetic-verifier.js";
test("exact arithmetic respects precedence, signs and rational division",()=>{
 assert.equal(calculateExpression("4000+30000").display,"34000");
 assert.equal(calculateExpression("32000-4000").display,"28000");
 assert.equal(calculateExpression("(2+3)×4").display,"20");
 assert.equal(calculateExpression("1/3+1/6").display,"1/2");
 assert.equal(calculateExpression("-2 * (3+4)").display,"-14");
});
test("reject ambiguous or invalid input and executable syntax",()=>{
 for(const input of ["1/0","2**3","1 2","1,200+3","2.5+1","process.exit()","2;3","(".repeat(18)+"1"+")".repeat(18),"9".repeat(19),"1+".repeat(65)+"1"])
   assert.equal(calculateExpression(input),null,input);
});
test("route only explicit arithmetic; do not route dates, URLs or narrative",()=>{
 assert.equal(routeArithmetic("Berapakah 2+2"),null);
 assert.equal(routeArithmetic("Hitung 4000+30000").display,"34000");
 assert.equal(routeArithmetic("berapa hasilnya 7/2?").display,"7/2");
 for(const input of ["2026-12-01","hitung 2026-12-01","hitung 1/12/2026","hitung harga barang Rp 20.000","calculate https://example.com","analisis 2+3"])
   assert.equal(routeArithmetic(input),null,input);
});
test("check exact equations and flag wrong totals without judging symbolic or localized data",()=>{
 const result=inspectArithmeticClaims("4000+30000 = 34000\n32000-4000 = 27000\n5.000 + 4.000 = 9.000\nX + 1 = 2\n1/3 = 0\n2026-12-01 = 2013");
 assert.equal(result.checked,2);
 assert.deepEqual(result.issues,[{expression:"32000-4000",claimed:"27000",expected:"28000"}]);
});
