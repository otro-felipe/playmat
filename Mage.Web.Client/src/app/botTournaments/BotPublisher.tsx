import { useMutation } from '@tanstack/react-query';
import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { useT } from '../i18n';
import { request } from '../tournaments/tournamentApi';
import { Button } from '../ui/Button';
import { ownedBotsApi, type OwnedBot } from './botTournamentApi';
import styles from './BotTournaments.module.css';

function publication(raw: FormDataEntryValue | null) {
  if (typeof raw !== 'string') return;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && 'deck' in parsed && 'ruleset' in parsed
      && parsed.deck && typeof parsed.deck === 'object' && parsed.ruleset && typeof parsed.ruleset === 'object') return parsed;
  } catch { /* The form retains the original text for correction. */ }
}

export function BotPublisher({ bots, close, published }: { bots: OwnedBot[]; close(): void; published(): Promise<void> }) {
  const t = useT();
  const [botId, setBotId] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [fileError, setFileError] = useState(false);
  const versionText = useRef<HTMLTextAreaElement>(null);

  async function readFile(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.item(0);
    setFileError(false);
    if (!file) return;
    if (file.size > 220 * 1024) { setFileError(true); return; }
    try {
      const content = await file.text();
      if (input.files?.item(0) === file && versionText.current) versionText.current.value = content;
    } catch {
      if (input.files?.item(0) === file) setFileError(true);
    }
  }
  const mutation = useMutation({
    async mutationFn({ name, archetype, body }: { name: string; archetype: string; body: object }) {
      const id = botId || (await request<OwnedBot>(ownedBotsApi, { name, archetype })).id;
      setBotId(id);
      await request(ownedBotsApi + '/' + encodeURIComponent(id) + '/versions', body);
    },
    async onSuccess() {
      await published();
      close();
    },
    onError() { void published(); },
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const body = publication(form.get('version'));
    setInvalid(!body);
    if (body) mutation.mutate({ name: String(form.get('name') ?? '').trim(), archetype: String(form.get('archetype') ?? '').trim(), body });
  }
  return <form className={styles.form} onSubmit={submit}>
    {!!bots.length && <label>{t('botCup.yourBot')}<select value={botId} onChange={(event) => setBotId(event.target.value)} disabled={mutation.isPending}>
      <option value="">{t('botCup.newBot')}</option>
      {bots.map((bot) => <option key={bot.id} value={bot.id}>{bot.name} · {bot.archetype}</option>)}
    </select></label>}
    {!botId && <>
      <label>{t('botCup.botName')}<input name="name" maxLength={100} required /></label>
      <label>{t('botCup.archetype')}<input name="archetype" maxLength={100} required /></label>
    </>}
    <label className={styles.wide}>{t('botCup.versionJson')}
      <textarea ref={versionText} name="version" rows={9} spellCheck={false} autoCapitalize="none" required />
    </label>
    <label className={styles.wide}>{t('botCup.importVersionFile')}
      <input type="file" accept=".json,application/json" onChange={(event) => void readFile(event)} disabled={mutation.isPending} />
    </label>
    {fileError && <p role="alert">{t('botCup.importVersionError')}</p>}
    <div className={styles.actions}>
      <Button variant="decision" type="submit" busy={mutation.isPending}>{t('botCup.publish')}</Button>
      <Button variant="quiet" onClick={close} disabled={mutation.isPending}>{t('cup.cancel')}</Button>
    </div>
    {invalid && <p role="alert">{t('botCup.versionInvalid')}</p>}
    {!invalid && mutation.error && <p role="alert">{mutation.error.message}</p>}
  </form>;
}
