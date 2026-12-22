import { beforeEach, expect, it, vi } from "vitest";
import { createFileDropBatch } from "./fileDropApi";
import { fileDropInputs, type FileDropPlan } from "./fileDropPlanApi";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("./desktopApi", () => ({ desktopApi: { fileCommand: invoke } }));
const binding = {workspaceId:"w",generation:"g"};
const entry = (relativePath:string, directory=false) => ({relativePath, directory, sourceStamp:"stamp",sourcePath:"/ext/"+relativePath,size:1,modifiedMs:null,problem:null,conflict:null});
const conflict = {suggestedName:"docs (2)",reason:"重名",update:null,size:null,modifiedMs:null};
const tree:FileDropPlan = {parentIdentity:"root",entries:[
  {...entry("docs",true),conflict}, entry("docs/empty",true),entry("docs/a.md"),{...entry("docs/link"),problem:"链接"},entry("b.md")
]};
beforeEach(() => {
  invoke.mockReset().mockImplementation(async (cmd,args) => {
    if(cmd==="file_drop_create_directory") return "id:"+args.input.name;
    if(cmd==="file_drop_prepare") return {intentId:args.sourcePath};
    return {versionNumber:1,documentId:9};
  });
});
it("renames a whole folder, creates empty directories, skips invalid items and binds children to the returned parent",async()=>{
  const inputs=fileDropInputs(tree,{},7,"reports");
  expect(inputs).toHaveLength(4);
  const outcomes=await createFileDropBatch(binding,inputs).run();
  expect(outcomes.map(o=>o.status)).toEqual(["directory","directory","success","success"]);
  expect(invoke.mock.calls[0][1].input).toMatchObject({name:"docs (2)",parentIdentity:"root",parentRelative:"reports"});
  expect(invoke.mock.calls[1][1].input).toMatchObject({name:"empty",parentIdentity:"id:docs (2)",parentRelative:"reports/docs (2)"});
  expect(invoke.mock.calls[2][1].target).toMatchObject({kind:"copy_to",name:"a.md",parentIdentity:"id:docs (2)",parentRelative:"reports/docs (2)"});
  expect(fileDropInputs(tree,{0:"skip"},7,"reports").map(i=>i.sourcePath)).toEqual(["/ext/b.md"]);
});
it("does not spill into an occupied directory or stop other items",async()=>{
  invoke.mockRejectedValueOnce({code:"REVISION_CONFLICT",message:"已被占用"});
  const results=await createFileDropBatch(binding,fileDropInputs(tree,{},7,"")).run();
  expect(results.map(o=>o.status)).toEqual(["error","error","error","success"]);
  expect(invoke.mock.calls.map(([cmd])=>cmd)).toEqual(["file_drop_create_directory","file_drop_prepare","file_drop_commit"]);
});
it("confirms a lost folder receipt with its original ID before continuing just that subtree",async()=>{
  invoke.mockRejectedValueOnce(new Error("失去响应"));
  const batch=createFileDropBatch(binding,fileDropInputs(tree,{},7,""));
  await batch.run();
  expect(invoke).toHaveBeenCalledTimes(3);
  const results=await batch.run();
  expect(invoke.mock.calls[3]).toEqual(invoke.mock.calls[0]);
  expect(results.map(o=>o.status)).toEqual(["directory","directory","success","success"]);
  expect(invoke.mock.calls.filter(([,args])=>args.sourcePath==="/ext/b.md")).toHaveLength(1);
});
it("reserves the missing workspace root once before creating siblings",async()=>{
  const inputs=fileDropInputs({parentIdentity:"",entries:[entry("a"),entry("b")]},{},null,"");
  await createFileDropBatch(binding,inputs).run();
  expect(invoke.mock.calls.filter(([cmd])=>cmd==="file_drop_create_directory")).toHaveLength(1);
  expect(invoke.mock.calls[3][1].target.parentIdentity).toBe("id:");
});
it("keeps top-level files actionable if workspace root creation loses a race",async()=>{
  invoke.mockRejectedValueOnce({code:"REVISION_CONFLICT",message:"根目录刚创建"});
  const results=await createFileDropBatch(binding,fileDropInputs({parentIdentity:"",entries:[entry("a"),entry("b")]},{},null,"")).run();
  expect(results.map(o=>o.recheckParent)).toEqual(["",""]);
  expect(invoke).toHaveBeenCalledTimes(1);
});
