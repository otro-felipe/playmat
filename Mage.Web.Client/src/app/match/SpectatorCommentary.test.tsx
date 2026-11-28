import { act, fireEvent, render, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { SpectatorCommentary, SpectatorCommentaryProvider, SpectatorChatBubble } from './SpectatorCommentary';
import { spectatorFeed } from './spectatorFeed';

afterEach(() => { vi.useRealTimers(); });
const players = [{ playerId: 'one', name: 'Agente' }, { playerId: 'two', name: 'Agente2' }];
const chat = { at: 990, messageId: 'same', playerName: 'Agente', message: 'Buen ataque' };
const note = { at: 1000, lineId: 'same', playerId: 'two', playerName: 'Agente2', reasoning: 'Guardo [Bosque](card://Forest) para después.', turn: 3 };

test('only the last real message appears beside its seat and a deduplicated line opens from chat', () => {
  vi.useFakeTimers(); vi.setSystemTime(1001);
  const feed = spectatorFeed('game', [note, note], [chat, chat]);
  const page = render(<SpectatorCommentaryProvider gameId="game" players={players} events={feed}>
    <div aria-label="seat one"><SpectatorChatBubble playerId="one" side="lower" /></div>
    <div aria-label="seat two"><SpectatorChatBubble playerId="two" side="upper" /></div>
    <SpectatorCommentary />
  </SpectatorCommentaryProvider>);
  expect(within(page.getByLabelText('seat one')).queryByText(/Guardo/)).toBeNull();
  expect(within(page.getByLabelText('seat two')).queryByRole('status')).toBeNull();
  expect(within(page.getByLabelText('seat one')).getByText('Buen ataque')).toBeTruthy();
  fireEvent.click(page.getByRole('button', { name: 'Chat' }));
  const rows = within(page.getByRole('list')).getAllByRole('listitem');
  expect(rows).toHaveLength(2);
  expect(rows[0].textContent).toMatch(/Agente.*Table chat.*Buen ataque/);
  // The first seat speaks on the left of the timeline, the second on the right.
  expect(rows[0].getAttribute('data-side')).toBe('left');
  expect(rows[1].getAttribute('data-side')).toBe('right');
  expect(rows.every((row) => !row.querySelector('i[aria-hidden="true"]'))).toBe(true);
  expect(rows[1].querySelector('time')).toBeTruthy();
  expect(rows[1].textContent).toContain('Agente2');
  // A pilot's line shows a short preview; the full explanation opens in its own dialog.
  expect(rows[1].textContent).toContain('Pilot commentary');
  fireEvent.click(within(rows[1]).getByRole('button', { name: 'Pilot commentary' }));
  expect(within(page.getByRole('dialog')).getByText(/Guardo/)).toBeTruthy();
  fireEvent.click(within(page.getByRole('dialog')).getByRole('button', {name:'Close'}));
  expect(page.queryByRole('textbox')).toBeNull();
  act(() => { vi.advanceTimersByTime(60_000); });
  expect(within(page.getByLabelText('seat two')).queryByText(/Guardo/)).toBeNull();
  expect(within(page.getByRole('list')).getByRole('button',{name:'Pilot commentary'})).toBeTruthy();
});

test('a private player, replay or different game cannot mount a public audience note', () => {
  const feed = spectatorFeed('another-game', [note], [chat]);
  const page = render(<><SpectatorChatBubble playerId="two" side="upper" /><SpectatorCommentaryProvider
    gameId="game" players={players} events={feed}><SpectatorChatBubble playerId="two" side="lower" /><SpectatorCommentary /></SpectatorCommentaryProvider></>);
  fireEvent.click(page.getByRole('button', { name: 'Chat' }));
  expect(page.queryByText(/Guardo|Buen ataque/)).toBeNull();
});

test('a reconnected seat uses the table message’s original twelve-second deadline and never revives expired notes', () => {
  vi.useFakeTimers();
  vi.setSystemTime(13_000);
  const snapshot = (at: number) => <SpectatorCommentaryProvider gameId="game" players={players}
    events={spectatorFeed('game', [], [{ ...chat, at, playerName: 'Agente2' }])}>
    <SpectatorChatBubble playerId="two" side="upper" />
  </SpectatorCommentaryProvider>;
  const page = render(snapshot(1000));
  expect(page.queryByRole('status')).toBeNull();
  page.rerender(snapshot(2000));
  expect(page.getByRole('status')).toBeTruthy();
  act(() => { vi.advanceTimersByTime(999); });
  page.rerender(snapshot(2000));
  expect(page.getByRole('status')).toBeTruthy();
  act(() => { vi.advanceTimersByTime(1); });
  expect(page.queryByRole('status')).toBeNull();
  page.rerender(snapshot(2000));
  expect(page.queryByRole('status')).toBeNull();
});

test('public and both-hands links accept only audience-public explanations, preserving legacy notes only on their original scope', () => {
  const modern = { ...note, explanation: 'Explicit audience text', audience: 'public' as const };
  for (const visibility of ['public-board','both-hands'] as const) {
    expect(spectatorFeed('game', [note, { ...modern, lineId: 'new' }, { ...modern, lineId: 'private', audience: undefined }], [],visibility).map(e=>e.text)).toEqual(['Explicit audience text']);
  }
  expect(spectatorFeed('game',[note])[0].text).toBe(note.reasoning);
});

test('[PM-LINE-REPLAY-2] summarizes public commentary and keeps the full note in the detail dialog', async () => {
  const user = userEvent.setup();
  const feed = spectatorFeed('game', [
    {
      ...note, audience: 'public',
      explanation: '**Juego** [Bosque](card://Forest) y espero.\n\n- **Alternativas:** gastar el maná ahora.\n- **Por qué:** así puedo responder.',
      reasoning: 'Contenido privado de la sesión.',
    },
    { ...note, lineId: 'private', reasoning: '- **Línea elegida** Nota privada sin audiencia pública.' },
  ], [{ ...chat, message: 'Buen **ataque**\n- Línea elegida: es chat.' }], 'public-board');
  const page = render(<SpectatorCommentaryProvider gameId="game" players={players} events={feed}>
    <SpectatorCommentary />
  </SpectatorCommentaryProvider>);

  await user.click(page.getByRole('button', { name: 'Chat' }));
  const preview = page.getByRole('button', { name: 'Pilot commentary' });
  expect(within(preview).getByText('Juego Bosque y espero.')).toBeTruthy();
  expect(preview.getAttribute('aria-describedby')?.split(' ').map((id) => document.getElementById(id)?.textContent).join(' '))
    .toMatch(/Agente2.*Juego Bosque y espero/);
  expect(page.getByText(/Buen \*\*ataque\*\*/).textContent).toContain('Buen **ataque**\n- Línea elegida: es chat.');
  expect(page.queryByText(/gastar el maná|contenido privado|nota privada/i)).toBeNull();
  expect(page.queryByRole('button', { name: /Bosque/ })).toBeNull();
  await user.click(preview);
  const commentary = within(page.getByRole('dialog'));
  expect(commentary.getByText(/gastar el maná ahora/)).toBeTruthy();
  expect(commentary.getByText(/así puedo responder/)).toBeTruthy();
  expect(commentary.getByRole('button', { name: /Bosque/ })).toBeTruthy();
  expect(commentary.queryByText(/contenido privado|nota privada/i)).toBeNull();
});

test.each(['**Línea elegida**', '**Línea escogida:**', 'Line chosen:', '**Chosen line**'])(
  '[PM-LINE-REPLAY-2] extracts the chosen line from legacy bullet lists without exposing the display label (%s)',
  async (label) => {
    const user = userEvent.setup();
    const feed = spectatorFeed('game', [{
      ...note, audience: 'public',
      explanation: '### Evaluación\n\n- **Alternativas:** cedo la prioridad.\n- ' + label
        + ' Reservo [Choque](card://Shock) hasta el combate.\n- **Por qué:** todavía puedo responder.',
    }], [], 'public-board');
    const page = render(<SpectatorCommentaryProvider gameId="game" players={players} events={feed}>
      <SpectatorCommentary />
    </SpectatorCommentaryProvider>);
    await user.click(page.getByRole('button', { name: 'Chat' }));
    const preview = page.getByRole('button', { name: 'Pilot commentary' });
    expect(within(preview).getByText('Reservo Choque hasta el combate.')).toBeTruthy();
    expect(page.queryByText(/cedo la prioridad|todavía puedo responder|Evaluación/)).toBeNull();
    await user.click(preview);
    expect(within(page.getByRole('dialog')).getAllByRole('listitem')).toHaveLength(3);
  },
);

test.each([
  ['**Resumen:** Paso para ver qué hace.\nAquí empieza el detalle.', 'Paso para ver qué hace.'],
  ['Summary: Keep mana open.\nThis is the detail.', 'Keep mana open.'],
  ['## Turno 4\n\n- Paso.\n- Vuelvo a evaluar luego.', 'Paso.'],
  ['## Replay restored', 'Replay restored'],
])('[PM-LINE-REPLAY-2] previews an explicit summary or a readable fallback', async (explanation, summary) => {
  const user = userEvent.setup();
  const feed = spectatorFeed('game', [{ ...note, audience: 'public', explanation }], [], 'public-board');
  const page = render(<SpectatorCommentaryProvider gameId="game" players={players} events={feed}>
    <SpectatorCommentary />
  </SpectatorCommentaryProvider>);
  await user.click(page.getByRole('button', { name: 'Chat' }));
  expect(within(page.getByRole('button', { name: 'Pilot commentary' })).getByText(summary)).toBeTruthy();
});

test('[PM-LINE-REPLAY-2] opens formatted commentary with an accessible card preview', async () => {
  const user = userEvent.setup();
  const feed = spectatorFeed('game', [{
    ...note,
    audience: 'public',
    explanation: '### Attack now\n\n- **Chosen:** attack with the flyer.\n- **Alternative:** hold [Llanowar Elves](card://Llanowar%20Elves) back.',
  }], [], 'public-board');
  const page = render(<SpectatorCommentaryProvider gameId="game" players={players} events={feed}>
    <SpectatorCommentary />
  </SpectatorCommentaryProvider>);

  await user.click(page.getByRole('button', { name: 'Chat' }));
  await user.click(page.getByRole('button', { name: 'Pilot commentary' }));
  const commentary = within(page.getByRole('dialog'));
  expect(commentary.getByRole('heading', { name: 'Attack now' })).toBeTruthy();
  expect(commentary.getAllByRole('listitem')).toHaveLength(2);
  expect(commentary.getByText('Chosen:').tagName).toBe('STRONG');
  const preview = commentary.getByRole('button', { name: /Llanowar Elves/ });
  act(() => { preview.focus(); });
  await user.keyboard('{Enter}');
  expect(preview.getAttribute('aria-expanded')).toBe('true');
});
