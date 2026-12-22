import { expect, it, vi } from 'vitest';
const { register } = vi.hoisted(()=>({register:vi.fn(()=>()=>{})}));
vi.mock('../upstream/client/ui-conversation/src/client/input/editor/keymap.ts',()=>({registerComposerKeymap:register}));
import { installDraftKeymap } from '../upstream/client/ui-conversation/src/client/input/editor/view-binding';
it('keeps paste and draft commands available while a model block prevents keyboard submission',()=>{
 const keyboard={submit:vi.fn(),paste:vi.fn(),space:vi.fn(),arbitrate:vi.fn(),dismissPopup:vi.fn(),steerQueue:vi.fn()};
 const gate={current:{locked:false,submitBlocked:true,machineBusy:false,canSteerQueue:false,running:false,steeringAvailable:true,busyEnter:'queue',uploadsPending:false,intakeFiles:vi.fn(),showToast:vi.fn(),t:vi.fn(),canAcceptDrop:true}};
 installDraftKeymap({} as never,keyboard as never,gate as never);
 const handlers=(register.mock.calls[0] as unknown as [unknown,Record<string,Function>])[1];
 expect(handlers.canSubmit()).toBe(false);
 handlers.submit(false);expect(keyboard.submit).not.toHaveBeenCalled();
 handlers.pasteText('保留草稿');expect(keyboard.paste).toHaveBeenCalledWith('保留草稿');
 gate.current.submitBlocked=false;
 expect(handlers.canSubmit()).toBe(true);
 gate.current.locked=true;
 expect(handlers.canSubmit()).toBe(false);
 handlers.pasteText('不可编辑');expect(keyboard.paste).toHaveBeenCalledTimes(1);
});
