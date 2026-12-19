import test from "node:test";
import assert from "node:assert/strict";
import {
  createSocialBrief, createSocialDraft, createSocialCalendarProposal
} from "../src/social/social-agent.js";

const brief = () => createSocialBrief({
  id: "brief-1", topic: "AI productivity", objective: "educate",
  audience: "small business owners", language: "English", tone: "clear",
  contentType: "short_video", platforms: ["instagram", "tiktok"]
});

test("brief is immutable and explicitly non-publishable", () => {
  const value = brief();
  assert.equal(value.version, 1);
  assert.equal(value.status, "draft_only");
  assert.equal(value.publishable, false);
  assert.ok(Object.isFrozen(value));
  assert.ok(Object.isFrozen(value.platforms));
});

test("brief rejects invalid and duplicate platforms", () => {
  assert.throws(() => createSocialBrief({
    id:"b",topic:"x",objective:"x",audience:"x",language:"en",tone:"x",
    contentType:"short_video",platforms:["instagram","instagram"]
  }), /duplicate_platform/);
  assert.throws(() => createSocialBrief({
    id:"b",topic:"x",objective:"x",audience:"x",language:"en",tone:"x",
    contentType:"short_video",platforms:["unknown"]
  }), /invalid_platform/);
});

test("draft requires a valid draft-only brief and owner review", () => {
  const value = createSocialDraft({
    id:"draft-1", brief:brief(), caption:"A useful caption",
    callToAction:"Learn more", hashtags:["#BORAI","#AI"],
    variants:{instagram:"Instagram version",tiktok:"TikTok version"}
  });
  assert.equal(value.status, "needs_owner_review");
  assert.equal(value.publishable, false);
  assert.equal(value.reviewRequired, true);
  assert.equal(value.variants.tiktok, "TikTok version");
  assert.ok(Object.isFrozen(value.hashtags));
  assert.throws(() => createSocialDraft({
    id:"d", brief:{version:1,status:"ready",publishable:true}, caption:"x"
  }), /invalid_social_brief/);
});

test("draft rejects unrequested platform variants and malformed hashtags", () => {
  assert.throws(() => createSocialDraft({
    id:"d",brief:brief(),caption:"x",variants:{youtube:"not requested"}
  }), /invalid_variant_platform/);
  assert.throws(() => createSocialDraft({
    id:"d",brief:brief(),caption:"x",hashtags:["not-a-hashtag"]
  }), /invalid_hashtags/);
});

test("calendar is a proposal, never a scheduler or publisher", () => {
  const value = createSocialCalendarProposal([
    {id:"slot-1",date:"2027-01-10",draftId:"draft-1"}
  ]);
  assert.equal(value.status, "proposal_only");
  assert.equal(value.schedulingEnabled, false);
  assert.equal(value.publishingEnabled, false);
  assert.equal(value.entries[0].scheduled, false);
  assert.equal(value.entries[0].published, false);
});

test("calendar rejects invalid dates and duplicate ids", () => {
  assert.throws(() => createSocialCalendarProposal([
    {id:"slot",date:"not-a-date",draftId:"draft"}
  ]), /invalid_calendar_date/);
  assert.throws(() => createSocialCalendarProposal([
    {id:"slot",date:"2027-02-30",draftId:"draft"}
  ]), /invalid_calendar_date/);
  assert.throws(() => createSocialCalendarProposal([
    {id:"slot",date:"2027-01-10",draftId:"d"},
    {id:"slot",date:"2027-01-11",draftId:"d"}
  ]), /duplicate_calendar_entry/);
});
