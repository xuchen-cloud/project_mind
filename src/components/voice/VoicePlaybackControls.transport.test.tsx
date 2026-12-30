import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mock = vi.hoisted(() => ({ position: 0, seek: vi.fn(), modern: true, frame: undefined as FrameRequestCallback | undefined }));
vi.mock('../../state/layout-mode', () => ({ useModernLayout: () => mock.modern }));
vi.mock('../../services/desktopApi', () => ({ desktopApi: { toFileUrl: vi.fn() } }));
vi.mock('../../lib/voice-player', () => ({ VoicePlayer: class {
  duration = 60;
  get position() { return mock.position; }
  load = async () => {};
  play = async () => true;
  pause() {}
  seek(value: number) { mock.seek(value); mock.position = value; }
  setSpeed() {}
  dispose() {}
} }));
import { VoicePlaybackControls } from './VoicePlaybackControls';
const chunks = [{ source: 'microphone' as const, epoch: 1, startMs: 0, durationMs: 60000, path: 'audio.wav' }];
const availability = vi.fn();
beforeEach(() => {
  mock.position = 0; mock.modern = true; mock.seek.mockClear(); mock.frame = undefined;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { mock.frame = callback; return 1; });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
async function mount(onPositionChange = vi.fn()) {
  const props = { sessionId: 'one', chunks, visible: true, onAvailability: availability, onPositionChange };
  let view!: ReturnType<typeof render>;
  await act(async () => { view = render(<VoicePlaybackControls {...props} />); });
  return { ...view, props, onPositionChange };
}
it('provides compact modern transport and bounded ten-second seeks', async () => {
  const { container, onPositionChange } = await mount();
  expect(container.querySelector('.voice-transport')).toBeTruthy();
  for (const button of container.querySelectorAll('.voice-transport button')) {
    expect(button.getAttribute('data-button-variant')).toBe('layout');
    expect(button.getAttribute('data-size')).toBe('layout');
  }
  expect(screen.getByRole('button', { name: '快退 10 秒' }).getAttribute('title')).toBe('快退 10 秒');
  fireEvent.click(screen.getByRole('button', { name: '快退 10 秒' }));
  expect(mock.seek).toHaveBeenLastCalledWith(0);
  fireEvent.click(screen.getByRole('button', { name: '快进 10 秒' }));
  expect(onPositionChange).toHaveBeenLastCalledWith(10000);
  fireEvent.change(screen.getByRole('slider'), { target: { value: '58000' } });
  fireEvent.click(screen.getByRole('button', { name: '快进 10 秒' }));
  expect(mock.seek).toHaveBeenLastCalledWith(60);
});
it('reports playback at 200ms intervals and resets when session changes', async () => {
  const view = await mount();
  view.onPositionChange.mockClear();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '播放录音' })); });
  act(() => { mock.position = 0.016; mock.frame?.(16); });
  act(() => { mock.position = 0.12; mock.frame?.(120); });
  expect(view.onPositionChange).not.toHaveBeenCalled();
  act(() => { mock.position = 0.22; mock.frame?.(220); });
  expect(view.onPositionChange).toHaveBeenCalledExactlyOnceWith(220);
  await act(async () => { view.rerender(<VoicePlaybackControls {...view.props} sessionId="two" />); });
  expect(view.onPositionChange).toHaveBeenLastCalledWith(0);
});
it('retains classic playback controls', async () => {
  mock.modern = false;
  const { container } = await mount();
  expect(container.querySelector('.voice-transport')).toBeNull();
  expect(screen.getByRole('button', { name: '播放录音' }).textContent).toBe('播放');
});
it('reports the final position when playback finishes', async () => {
  const { onPositionChange } = await mount();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '播放录音' })); });
  act(() => { mock.position = 60; mock.frame?.(16); });
  expect(onPositionChange).toHaveBeenLastCalledWith(60000);
  expect(screen.getByRole('button', { name: '播放录音' })).toBeTruthy();
});
it('preserves source navigation and native keyboard controls', async () => {
  const view = await mount();
  await act(async () => {
    view.rerender(<VoicePlaybackControls {...view.props} sourceTimeMs={12000} sourceNavigationKey="source" />);
  });
  expect(mock.seek).toHaveBeenLastCalledWith(12);
  expect(screen.getByRole('status').textContent).toContain('已定位录音来源 0:12');
  expect(screen.getByRole('slider').tagName).toBe('INPUT');
  expect(screen.getByRole('combobox', { name: '播放倍速' }).tagName).toBe('SELECT');
});
