import { useEffect, useId, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { Button } from '@actual-app/components/button';
import { Select } from '@actual-app/components/select';
import { Text } from '@actual-app/components/text';
import { theme } from '@actual-app/components/theme';
import { spacing } from '@actual-app/components/tokens';
import { View } from '@actual-app/components/view';
import { listen, send } from '@actual-app/core/platform/client/connection';
import type { ReceiptView } from '@actual-app/core/server/receipts/receipts';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { Page } from '#components/Page';
import { useAccounts } from '#hooks/useAccounts';
import { useDateFormat } from '#hooks/useDateFormat';
import { addNotification } from '#notifications/notificationsSlice';
import { useDispatch } from '#redux';

import { ReceiptCard } from './ReceiptCard';

type Filter = 'waiting' | 'linked' | 'ignored' | 'all';

const RECEIPTS_QUERY_KEY = ['receipts'];

export function ReceiptsPage() {
  const { t } = useTranslation();
  const id = useId();
  const dispatch = useDispatch();
  const dateFormat = useDateFormat() || 'MM/dd/yyyy';
  const { data: accounts = [] } = useAccounts();
  const openAccounts = accounts.filter(account => !account.closed);

  const [filter, setFilter] = useState<Filter>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [isConfirmingLinkAll, setIsConfirmingLinkAll] = useState(false);

  function notify(message: string, type: 'message' | 'error' = 'message') {
    dispatch(addNotification({ notification: { type, message } }));
  }

  function notifyError(message: string, error: unknown) {
    // Errors from the server arrive as plain objects with a message
    const detail =
      error instanceof Error
        ? error.message
        : typeof error === 'object' && error !== null && 'message' in error
          ? String(error.message)
          : JSON.stringify(error);
    notify(`${message} ${detail}`, 'error');
  }

  const queryClient = useQueryClient();
  const { data: receipts = null, error: loadError } = useQuery({
    queryKey: RECEIPTS_QUERY_KEY,
    queryFn: () => send('receipts-list'),
  });
  const reload = () =>
    void queryClient.invalidateQueries({ queryKey: RECEIPTS_QUERY_KEY });

  // Reload when an undo, or another device, changes receipts or transactions
  useEffect(() => {
    const invalidate = () =>
      void queryClient.invalidateQueries({ queryKey: RECEIPTS_QUERY_KEY });
    const stopUndo = listen('undo-event', invalidate);
    const stopSync = listen('sync-event', event => {
      if (
        (event.type === 'success' || event.type === 'applied') &&
        event.tables.some(
          table => table === 'receipts' || table === 'transactions',
        )
      ) {
        invalidate();
      }
    });
    return () => {
      stopUndo();
      stopSync();
    };
  }, [queryClient]);

  async function run(busy: string, action: () => Promise<unknown>) {
    setBusyId(busy);
    try {
      await action();
    } finally {
      setBusyId(null);
      setIsConfirmingLinkAll(false);
      reload();
    }
  }

  async function onImport() {
    const files = await window.Actual.openFileDialog({
      filters: [{ name: t('Receipts file'), extensions: ['json'] }],
    });
    if (!files || files.length === 0) {
      return;
    }
    await run('import', async () => {
      try {
        const response = await send('receipts-import', {
          filepath: files[0],
        });
        if (response.error !== null) {
          notify(
            `${t('Could not import the receipts.')} ${response.error}`,
            'error',
          );
          return;
        }
        notify(
          t('Receipts imported. New: {{added}}, updated: {{updated}}.', {
            added: response.result.added,
            updated: response.result.updated,
          }),
        );
      } catch (error) {
        notifyError(t('Could not import the receipts.'), error);
      }
    });
  }

  async function onLinkAll() {
    await run('link-all', async () => {
      try {
        const response = await send('receipts-link-all');
        if (response.error !== null) {
          notify(
            `${t('Could not link the receipts.')} ${response.error}`,
            'error',
          );
          return;
        }
        notify(
          t('Receipts linked: {{count}}. Press Ctrl+Z to undo them all.', {
            count: response.result,
          }),
        );
      } catch (error) {
        notifyError(t('Could not link the receipts.'), error);
      }
    });
  }

  async function onAction(
    receipt: ReceiptView,
    failure: string,
    action: () => Promise<{ error: string | null }>,
  ) {
    await run(receipt.id, async () => {
      try {
        const { error } = await action();
        if (error !== null) {
          notify(`${failure} ${error}`, 'error');
        }
      } catch (error) {
        notifyError(failure, error);
      }
    });
  }

  const all = receipts ?? [];
  // A linked receipt whose transaction was deleted needs attention again
  const needsLink = (receipt: ReceiptView) =>
    receipt.status === 'waiting' ||
    (receipt.status === 'linked' && !receipt.transaction);
  const counts = {
    waiting: all.filter(needsLink).length,
    linked: all.filter(r => r.status === 'linked' && r.transaction).length,
    ignored: all.filter(r => r.status === 'ignored').length,
  };
  const visible = all.filter(receipt => {
    switch (filter) {
      case 'waiting':
        return needsLink(receipt);
      case 'linked':
        return receipt.status === 'linked' && receipt.transaction;
      case 'ignored':
        return receipt.status === 'ignored';
      default:
        return true;
    }
  });
  const linkAllCount = all.filter(receipt => receipt.auto_linkable).length;
  const isBusy = busyId !== null;

  return (
    <Page header={t('Receipts')}>
      <View style={{ flex: 1, minHeight: 0, gap: spacing.lg }}>
        <View
          style={{
            flexDirection: 'row',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: spacing.lg,
            padding: spacing.md,
            border: `1px solid ${theme.tableBorder}`,
            borderRadius: 6,
            backgroundColor: theme.tableBackground,
          }}
        >
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: spacing.sm,
            }}
          >
            <label htmlFor={`${id}-filter`}>
              <Trans>Show</Trans>
            </label>
            <Select
              id={`${id}-filter`}
              value={filter}
              onChange={setFilter}
              options={[
                ['all', t('All ({{count}})', { count: all.length })],
                [
                  'waiting',
                  t('Waiting ({{count}})', { count: counts.waiting }),
                ],
                ['linked', t('Linked ({{count}})', { count: counts.linked })],
                [
                  'ignored',
                  t('Ignored ({{count}})', { count: counts.ignored }),
                ],
              ]}
            />
          </View>
          <View style={{ flex: 1 }} />
          <Button
            variant="primary"
            isDisabled={isBusy}
            onPress={() => void onImport()}
          >
            <Trans>Import receipts…</Trans>
          </Button>
        </View>

        {linkAllCount > 0 && (
          <View
            style={{
              flexDirection: 'row',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: spacing.md,
              padding: spacing.md,
              borderRadius: 6,
              backgroundColor: theme.noticeBackgroundLight,
              color: theme.noticeTextLight,
            }}
          >
            <Text style={{ flex: 1, minWidth: 300 }}>
              {isConfirmingLinkAll ? (
                <Trans count={linkAllCount}>
                  Link all {{ count: linkAllCount }} receipts to their only
                  matching transaction? You can undo them all with Ctrl+Z.
                </Trans>
              ) : (
                <Trans count={linkAllCount}>
                  Receipts with exactly one matching transaction:{' '}
                  {{ count: linkAllCount }}.
                </Trans>
              )}
            </Text>
            {isConfirmingLinkAll ? (
              <>
                <Button
                  isDisabled={isBusy}
                  onPress={() => setIsConfirmingLinkAll(false)}
                >
                  <Trans>Cancel</Trans>
                </Button>
                <Button
                  variant="primary"
                  isDisabled={isBusy}
                  onPress={() => void onLinkAll()}
                >
                  <Trans>Link them</Trans>
                </Button>
              </>
            ) : (
              <Button
                variant="primary"
                isDisabled={isBusy}
                onPress={() => setIsConfirmingLinkAll(true)}
              >
                <Trans count={linkAllCount}>
                  Link {{ count: linkAllCount }}
                </Trans>
              </Button>
            )}
          </View>
        )}

        {loadError ? (
          <Text style={{ color: theme.errorText }}>
            <Trans>Could not load the receipts:</Trans> {loadError.message}
          </Text>
        ) : receipts === null ? (
          <Text style={{ color: theme.pageTextSubdued }}>
            <Trans>Loading…</Trans>
          </Text>
        ) : all.length === 0 ? (
          <Text style={{ color: theme.pageTextSubdued }}>
            <Trans>
              No receipts yet. Run receipt-ingest export, then press Import
              receipts and choose the file it wrote.
            </Trans>
          </Text>
        ) : visible.length === 0 ? (
          <Text style={{ color: theme.pageTextSubdued }}>
            <Trans>No receipts here.</Trans>
          </Text>
        ) : (
          <View
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: 'auto',
              gap: spacing.md,
              paddingBottom: spacing.lg,
            }}
          >
            {visible.map(receipt => (
              <ReceiptCard
                key={receipt.id}
                receipt={receipt}
                accounts={openAccounts}
                dateFormat={dateFormat}
                isBusy={isBusy}
                onLink={transactionId =>
                  void onAction(receipt, t('Could not link the receipt.'), () =>
                    send('receipts-link', { id: receipt.id, transactionId }),
                  )
                }
                onAddTransaction={accountId =>
                  void onAction(
                    receipt,
                    t('Could not add the transaction.'),
                    () =>
                      send('receipts-add-transaction', {
                        id: receipt.id,
                        accountId,
                      }),
                  )
                }
                onUnlink={() =>
                  void onAction(
                    receipt,
                    t('Could not unlink the receipt.'),
                    () => send('receipts-unlink', { id: receipt.id }),
                  )
                }
                onIgnore={() =>
                  void onAction(
                    receipt,
                    t('Could not ignore the receipt.'),
                    () => send('receipts-ignore', { id: receipt.id }),
                  )
                }
                onRestore={() =>
                  void onAction(
                    receipt,
                    t('Could not restore the receipt.'),
                    () => send('receipts-restore', { id: receipt.id }),
                  )
                }
              />
            ))}
          </View>
        )}
      </View>
    </Page>
  );
}
