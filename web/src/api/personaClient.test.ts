import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';
import { createProbeInWindow } from '../probe/probeEvaluator';
import { renderPersonaPanelMarkup } from '../studio/PersonaPanel';
import type {
  PersonaStepRequest,
  PersonaStepResponse,
  ProbeSnapshot,
} from '../types/contracts';
import {
  PersonaApiError,
  createInitialPersonaSession,
  requestPersonaStep,
  runPersonaSessionLoop,
} from './personaClient';

const SAMPLE_PROBE: ProbeSnapshot = {
  viewport_mode: 'desktop',
  viewport_width: 1024,
  viewport_height: 430,
  active_node_id: 'bz-2',
  modal_trap_detected: false,
  nodes: [],
  defects: [],
  visible_copy_sample: 'Municipal Housing Portal',
};

describe('personaClient & PersonaPanel stateful agent loop', () => {
  it('posts PersonaStepRequest to /api/persona/step and surfaces PersonaApiError on failure', async () => {
    const okResp: PersonaStepResponse = {
      interaction_id: 'v1_turn_1',
      model: 'gemini-helium',
      latency_ms: 412,
      action: 'TAB',
      target_node_id: null,
      persona_thought: 'Tabbing to the help button.',
      spoken_screen_reader: 'Button, unlabeled.',
      barrier_summary: null,
      usage: {
        total_tokens: 420,
        total_input_tokens: 340,
        total_cached_tokens: 0,
        total_output_tokens: 80,
        total_thought_tokens: 20,
      },
    };

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => okResp,
    });

    const result = await requestPersonaStep(
      {
        persona_id: 'maya',
        target_title: 'Civic Portal',
        user_goal: 'Open and dismiss help dialog',
        step_index: 1,
        max_steps: 6,
        previous_interaction_id: null,
        last_action_effect: null,
        probe: SAMPLE_PROBE,
      },
      mockFetch as unknown as typeof fetch
    );

    expect(mockFetch).toHaveBeenCalledWith(
      '/api/persona/step',
      expect.objectContaining({ method: 'POST' })
    );
    expect(result.interaction_id).toBe('v1_turn_1');
    expect(result.action).toBe('TAB');

    const failFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({
        error: 'GEMINI_API_KEY is not configured on the server.',
        code: 'gemini_not_configured',
      }),
    });

    await expect(
      requestPersonaStep(
        {
          persona_id: 'maya',
          user_goal: 'Submit form',
          step_index: 1,
          max_steps: 6,
          previous_interaction_id: null,
          last_action_effect: null,
          probe: SAMPLE_PROBE,
        },
        failFetch as unknown as typeof fetch
      )
    ).rejects.toMatchObject({
      name: 'PersonaApiError',
      status: 503,
      code: 'gemini_not_configured',
    } satisfies Partial<PersonaApiError>);
  });

  it('chains previous_interaction_id across turns, mutates live DOM via probe, and halts on BLOCKED', async () => {
    const trappedHtml = `<!doctype html>
      <html><body>
        <button id="open-help">Help</button>
        <div id="help-modal" role="dialog" aria-modal="true" data-focus-trap="true" style="display:none;">
          <input id="case-ref" type="text" aria-label="Dossier Ref" />
          <button id="validate-btn">Validate</button>
        </div>
        <script>
          const btn = document.getElementById('open-help');
          const modal = document.getElementById('help-modal');
          const input = document.getElementById('case-ref');
          btn.addEventListener('click', () => {
            modal.style.display = 'block';
            input.focus();
          });
        </script>
      </body></html>`;

    const dom = new JSDOM(trappedHtml, {
      runScripts: 'dangerously',
      url: 'http://localhost/',
    });
    const probe = createProbeInWindow(dom.window as unknown as Window, dom.window.document, {
      viewportMode: 'desktop',
      showOverlays: true,
      listenMessages: false,
    });

    let latestSnap = probe.runProbe();
    const sentRequests: PersonaStepRequest[] = [];
    const highlights: Array<string | null> = [];

    const mockCaller = vi.fn(async (req: PersonaStepRequest): Promise<PersonaStepResponse> => {
      sentRequests.push(req);
      if (req.step_index === 1) {
        return {
          interaction_id: 'int_turn_1',
          model: 'gemini-helium',
          latency_ms: 310,
          action: 'TAB',
          target_node_id: null,
          persona_thought: 'Moving focus to the Help button.',
          spoken_screen_reader: 'Button, Help.',
          barrier_summary: null,
          usage: {
            total_tokens: 300,
            total_input_tokens: 240,
            total_cached_tokens: 0,
            total_output_tokens: 60,
            total_thought_tokens: 15,
          },
        };
      }
      if (req.step_index === 2) {
        return {
          interaction_id: 'int_turn_2',
          model: 'gemini-helium',
          latency_ms: 280,
          action: 'ENTER',
          target_node_id: null,
          persona_thought: 'Activating Help to inspect instructions.',
          spoken_screen_reader: 'Dialog opened. Textbox, Dossier Ref.',
          barrier_summary: null,
          usage: {
            total_tokens: 350,
            total_input_tokens: 280,
            total_cached_tokens: 190,
            total_output_tokens: 70,
            total_thought_tokens: 18,
          },
        };
      }
      if (req.step_index === 3) {
        return {
          interaction_id: 'int_turn_3',
          model: 'gemini-helium',
          latency_ms: 260,
          action: 'ESCAPE',
          target_node_id: null,
          persona_thought: 'Pressing Escape to dismiss the dialog.',
          spoken_screen_reader: 'Escape pressed. Dialog still open.',
          barrier_summary: null,
          usage: {
            total_tokens: 390,
            total_input_tokens: 310,
            total_cached_tokens: 250,
            total_output_tokens: 80,
            total_thought_tokens: 22,
          },
        };
      }
      return {
        interaction_id: 'int_turn_4',
        model: 'gemini-helium',
        latency_ms: 250,
        action: 'BLOCKED',
        target_node_id: null,
        persona_thought: 'Escape failed and no close button exists. Focus is trapped.',
        spoken_screen_reader: 'Trapped inside dialog. Cannot return to main form.',
        barrier_summary: 'Help modal traps keyboard focus and ignores Escape key.',
        usage: {
          total_tokens: 410,
          total_input_tokens: 330,
          total_cached_tokens: 290,
          total_output_tokens: 80,
          total_thought_tokens: 20,
        },
      };
    });

    try {
      const finalState = await runPersonaSessionLoop(createInitialPersonaSession('maya', 6), {
        slot: 'before',
        targetTitle: 'Civic Portal',
        userGoal: 'Open help, close it, and submit',
        getSnapshot: () => latestSnap,
        executeDomAction: async (action, targetNodeId) => {
          const res = probe.executeAction(action, targetNodeId);
          latestSnap = res.snapshot;
          return res;
        },
        highlightNode: (id) => highlights.push(id),
        callPersonaStep: mockCaller,
        stepDelayMs: 0,
        nowTimestamp: () => '20:55:00',
      });

      expect(finalState.status).toBe('blocked');
      expect(finalState.current_step).toBe(4);
      expect(finalState.steps).toHaveLength(4);
      expect(finalState.last_interaction_id).toBe('int_turn_4');
      expect(finalState.final_barrier_summary).toContain('traps keyboard focus');
      expect(finalState.cached_tokens).toBe(190 + 250 + 290);
      expect(finalState.total_latency_ms).toBe(310 + 280 + 260 + 250);

      // Verify exact previous_interaction_id chaining across turns 1..4
      expect(sentRequests[0].previous_interaction_id).toBeNull();
      expect(sentRequests[1].previous_interaction_id).toBe('int_turn_1');
      expect(sentRequests[2].previous_interaction_id).toBe('int_turn_2');
      expect(sentRequests[3].previous_interaction_id).toBe('int_turn_3');

      // Verify live DOM mutation happened and fed back into the next turn's ProbeSnapshot
      expect(sentRequests[2].probe.modal_trap_detected).toBe(true);
      expect(sentRequests[3].last_action_effect).toContain('focus trap confirmed');
      expect(highlights.length).toBeGreaterThan(0);

      // Verify PersonaPanel renders the timeline, chain telemetry, and barrier callout cleanly
      const html = renderPersonaPanelMarkup({
        activeSlot: 'before',
        selectedPersona: 'maya',
        viewportMode: 'desktop',
        reasoningModel: 'gemini-helium',
        before: finalState,
        after: createInitialPersonaSession('maya', 6),
        canRunBefore: true,
        canRunAfter: true,
      });
      const panelDom = new JSDOM(html);
      const doc = panelDom.window.document;

      expect(doc.querySelectorAll('.persona-selector-card')).toHaveLength(3);
      expect(doc.querySelectorAll('.timeline-step')).toHaveLength(4);
      expect(doc.querySelector('#persona-telemetry')?.textContent).toContain('gemini-helium');
      expect(doc.querySelector('#persona-telemetry')?.textContent).toContain('BLOCKED AT STEP 4/6');
      expect(doc.querySelector('#persona-telemetry')?.textContent).toContain('730 cached');
      expect(doc.querySelector('.barrier-callout')?.textContent).toContain(
        'traps keyboard focus'
      );
      expect(doc.querySelectorAll('[data-sr-transcript]')).toHaveLength(4);
    } finally {
      probe.destroy();
      dom.window.close();
    }
  });

  it('halts cleanly when AbortController cancels mid-session', async () => {
    const controller = new AbortController();
    const caller = vi.fn(async (req: PersonaStepRequest): Promise<PersonaStepResponse> => {
      if (req.step_index === 2) {
        controller.abort();
      }
      return {
        interaction_id: `int_${req.step_index}`,
        model: 'gemini-helium',
        latency_ms: 100,
        action: 'TAB',
        target_node_id: null,
        persona_thought: 'Tabbing forward.',
        spoken_screen_reader: 'Button.',
        barrier_summary: null,
        usage: {
          total_tokens: 100,
          total_input_tokens: 80,
          total_cached_tokens: 0,
          total_output_tokens: 20,
          total_thought_tokens: 5,
        },
      };
    });

    const finalState = await runPersonaSessionLoop(createInitialPersonaSession('arthur', 6), {
      slot: 'before',
      targetTitle: 'Transit Kiosk',
      userGoal: 'Buy day pass',
      getSnapshot: () => SAMPLE_PROBE,
      executeDomAction: async (action) => ({
        ok: true,
        action,
        effect: 'Moved focus',
        previous_node_id: null,
        active_node_id: 'bz-2',
        modal_trap_detected: false,
        snapshot: SAMPLE_PROBE,
      }),
      callPersonaStep: caller,
      abortSignal: controller.signal,
      stepDelayMs: 0,
    });

    expect(finalState.status).toBe('stopped');
    expect(finalState.steps).toHaveLength(1);
  });

  it('enforces max_steps cap and preserves prior timeline entries when a later turn errors', async () => {
    const capCaller = vi.fn(async (req: PersonaStepRequest): Promise<PersonaStepResponse> => ({
      interaction_id: `cap_${req.step_index}`,
      model: 'gemini-helium',
      latency_ms: 80,
      action: 'TAB',
      target_node_id: null,
      persona_thought: `Step ${req.step_index}`,
      spoken_screen_reader: 'Button.',
      barrier_summary: null,
      usage: {
        total_tokens: 90,
        total_input_tokens: 70,
        total_cached_tokens: 20,
        total_output_tokens: 20,
        total_thought_tokens: 5,
      },
    }));

    const capped = await runPersonaSessionLoop(createInitialPersonaSession('amina', 2), {
      slot: 'before',
      targetTitle: 'Shift Roster',
      userGoal: 'Toggle swap switch',
      getSnapshot: () => SAMPLE_PROBE,
      executeDomAction: async (action) => ({
        ok: true,
        action,
        effect: 'Focused next button',
        previous_node_id: 'bz-1',
        active_node_id: 'bz-2',
        modal_trap_detected: false,
        snapshot: SAMPLE_PROBE,
      }),
      callPersonaStep: capCaller,
      stepDelayMs: 0,
    });
    expect(capped.status).toBe('max_steps');
    expect(capped.steps).toHaveLength(2);
    expect(capped.total_tokens).toBe(180);

    // Mid-loop 429 error on step 2 keeps step 1 intact in timeline
    const errCaller = vi.fn(async (req: PersonaStepRequest): Promise<PersonaStepResponse> => {
      if (req.step_index === 2) {
        throw new PersonaApiError('Rate limit exceeded', 429, 'rate_limited', 15);
      }
      return {
        interaction_id: 'ok_1',
        model: 'gemini-helium',
        latency_ms: 110,
        action: 'TAB',
        target_node_id: null,
        persona_thought: 'First turn succeeded.',
        spoken_screen_reader: 'Button, Submit.',
        barrier_summary: null,
        usage: {
          total_tokens: 120,
          total_input_tokens: 90,
          total_cached_tokens: 0,
          total_output_tokens: 30,
          total_thought_tokens: 10,
        },
      };
    });

    const errored = await runPersonaSessionLoop(createInitialPersonaSession('maya', 4), {
      slot: 'before',
      targetTitle: 'Civic Portal',
      userGoal: 'Submit',
      getSnapshot: () => SAMPLE_PROBE,
      executeDomAction: async (action) => ({
        ok: true,
        action,
        effect: 'Moved focus',
        previous_node_id: null,
        active_node_id: 'bz-2',
        modal_trap_detected: false,
        snapshot: SAMPLE_PROBE,
      }),
      callPersonaStep: errCaller,
      stepDelayMs: 0,
    });
    expect(errored.status).toBe('error');
    expect(errored.steps).toHaveLength(1);
    expect(errored.last_interaction_id).toBe('ok_1');
    expect(errored.error).toContain('Rate limit exceeded');
  });
});
