import test from 'node:test';
import assert from 'node:assert/strict';
import {boundedTextCoverage,pdfTextCoverage,validateExtractPageCitations} from '../src/core/document-coverage.js';
test('coverage describes only bounded extracted text, preserving explicit client truncation',()=>{
 assert.deepEqual(boundedTextCoverage({content:'abcdef'},3),{text:'abc',chars:3,truncated:true});
 assert.equal(boundedTextCoverage({content:'short',truncated:true},10).truncated,true);
 assert.equal(boundedTextCoverage({content:'short'},10).truncated,false);
 assert.throws(()=>boundedTextCoverage({content:'x'},0));
});
test('page labels are distinct, positive, safe integers and confined to complete lines',()=>{
 const d={content:'### Page 4\r\nA\n### Page 1\nB\n### Page 4\n### Page 0\n### Page 999999999999999999999\n### Page\n9\n'};
 const r=pdfTextCoverage(d);assert.deepEqual(r.pages,[1,4]);assert.equal(r.pageCount,4);assert.equal(r.truncated,false);
});
test('server clipping cannot turn a partial page number into a valid citation',()=>{
 const text='### Page 1\nHello\n### Page 123\nHidden';const limit=text.indexOf('123')+1;
 const r=pdfTextCoverage({content:text},limit);assert.equal(r.text.endsWith('Page 1'),true);assert.deepEqual(r.pages,[1]);assert.equal(r.truncated,true);
 const other=pdfTextCoverage({content:'### Page 2\nText\n### Page 5',truncated:true});assert.deepEqual(other.pages,[2]);
});
test('citations outside the supplied context are removed with explicit disclosure',()=>{
 const d={content:'### Page 2\nText\n### Page 8\nHidden'};
 const answer=validateExtractPageCitations('A [PDF p. 2], B [PDF p. 8].',d,16);
 assert.match(answer,/\[PDF p\. 2\]/);assert.doesNotMatch(answer,/\[PDF p\. 8\]/);assert.match(answer,/rujukan halaman/);
 const noPages=validateExtractPageCitations('A [PDF p. 1].',{content:'No page boundaries'});assert.doesNotMatch(noPages,/\[PDF p\. 1\]/);assert.match(noPages,/rujukan halaman/);
});
test('no document or valid citation preserves the existing answer',()=>{
 assert.equal(validateExtractPageCitations('A [PDF p. 2]',null),'A [PDF p. 2]');
 assert.equal(validateExtractPageCitations('A [PDF p. 2]',{content:'### Page 2\nText'}),'A [PDF p. 2]');
});
