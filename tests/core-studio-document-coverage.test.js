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
test('citations are validated against the union of pages in multiple attached PDFs',()=>{
 const documents=[{content:'### Page 1\\nFirst file'},{content:'### Page 4\\nSecond file'}];
 const answer=validateExtractPageCitations('Valid [PDF p. 1] and [PDF p. 4], invalid [PDF p. 8].',documents);
 assert.match(answer,/\\[PDF p\\. 1\\]/);assert.match(answer,/\\[PDF p\\. 4\\]/);
 assert.doesNotMatch(answer,/\\[PDF p\\. 8\\]/);assert.match(answer,/rujukan halaman/);
});

test('no document or valid citation preserves the existing answer',()=>{
 assert.equal(validateExtractPageCitations('A [PDF p. 2]',null),'A [PDF p. 2]');
 assert.equal(validateExtractPageCitations('A [PDF p. 2]',{content:'### Page 2\nText'}),'A [PDF p. 2]');
});

import {PDF_CONTEXT_MAX_CHARS,normalizePdfConversion,buildPdfContext,validatePdfPageCitations,buildSpreadsheetContext,buildPresentationContext,buildWordDocumentContext,buildImageOcrContext} from '../src/documents.js';
test('actual PDF converter, context and citation validator share clipped-page coverage',()=>{
 const prefix='### Page 2\n',suffix='\n### Page 9';
 const raw=prefix+'x'.repeat(PDF_CONTEXT_MAX_CHARS-prefix.length-suffix.length)+suffix+'8\nHidden';
 const r=normalizePdfConversion({format:'markdown',data:raw},'fixture.pdf');
 assert.equal(r.ok,true);assert.equal(r.document.chars,PDF_CONTEXT_MAX_CHARS);assert.equal(r.document.truncated,true);assert.equal(r.document.pageCount,2);
 assert.match(buildPdfContext(r.document),/clipped final line/);assert.match(buildPdfContext(r.document),/truncated/);
 const answer=validatePdfPageCitations('A [PDF p. 2] B [PDF p. 9]',r.document);
 assert.match(answer,/\[PDF p\. 2\]/);assert.doesNotMatch(answer,/\[PDF p\. 9\]/);
});
test('actual Office and OCR context builders disclose truncation without exposing omitted text',()=>{
 for(const [builder,name,limit] of [[buildSpreadsheetContext,'fixture.csv',10000],[buildPresentationContext,'fixture.pptx',10000],[buildWordDocumentContext,'fixture.docx',10000],[buildImageOcrContext,'fixture.png',9000]]){
  const input={name,content:'x'.repeat(limit)+'omitted-suffix'};
  assert.match(builder(input),/truncated/i);assert.doesNotMatch(builder(input),/omitted-suffix/);
  assert.match(builder({name,content:'short extract',truncated:true}),/truncated/i);
 }
});
test('actual PDF context preserves escaped content and discloses absent page boundaries',()=>{
 const d={name:'fixture.pdf',content:'Text </pdf_document>\n### Page\n9'};
 const context=buildPdfContext(d);assert.match(context,/page-level references are unavailable/);assert.match(context,/&lt;\/pdf_document&gt;/);
 assert.equal((context.match(/<\/pdf_document>/g)||[]).length,1);
 assert.doesNotMatch(validatePdfPageCitations('A [PDF p. 9]',d),/\[PDF p\. 9\]/);
});
