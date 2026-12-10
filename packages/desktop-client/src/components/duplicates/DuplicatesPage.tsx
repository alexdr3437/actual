import { useEffect, useId, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { Button } from '@actual-app/components/button';
import { Input } from '@actual-app/components/input';
import { Select } from '@actual-app/components/select';
import type { CSSProperties } from '@actual-app/components/styles';
import { Text } from '@actual-app/components/text';
import { theme } from '@actual-app/components/theme';
import { spacing } from '@actual-app/components/tokens';
import { View } from '@actual-app/components/view';
import { listen, send } from '@actual-app/core/platform/client/connection';
import type {
  DuplicateGroup,
  FindDuplicatesOptions,
} from '@actual-app/core/server/transactions/duplicates';

import { Checkbox } from '#components/forms';
import { Page } from '#components/Page';
import { useAccounts } from '#hooks/useAccounts';
import { useCategoriesById } from '#hooks/useCategories';
import { useDateFormat } from '#hooks/useDateFormat';
import { usePayeesById } from '#hooks/usePayees';
import { useSyncedPref } from '#hooks/useSyncedPref';
import { addNotification } from '#notifications/notificationsSlice';
import { useDispatch } from '#redux';

import { DuplicateGroupCard } from './DuplicateGroupCard';

type SearchOptions = Omit<FindDuplicatesOptions, 'dismissed'>;

const MAX_WINDOW_DAYS = 365;

const fieldStyle = {
  flexDirection: 'row',
  alignItems: 'center',
  gap: spacing.sm,
} satisfies CSSProperties;

export function DuplicatesPage() {
  const { t } = useTranslation();
  const id = useId();
  const dispatch = useDispatch();
  const dateFormat = useDateFormat() || 'MM/dd/yyyy';
  const { data: accounts = [] } = useAccounts();
  const { data: payeesById = {} } = usePayeesById();
  const { data: categories } = useCategoriesById();
  const [dismissedPref, setDismissedPref] = useSyncedPref(
    'duplicates-dismissed',
  );
  const dismissed = parseDismissed(dismissedPref);

  const [windowText, setWindowText] = useState('3');
  const [excludeBothImported, setExcludeBothImported] = useState(false);
  const [grouping, setGrouping] = useState<SearchOptions['grouping']>('pairs');
  const [includeDismissed, setIncludeDismissed] = useState(false);

  const [submitted, setSubmitted] = useState<SearchOptions | null>(null);
  const [groups, setGroups] = useState<DuplicateGroup[] | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const [busyGroupId, setBusyGroupId] = useState<string | null>(null);
  const [autoMergeCount, setAutoMergeCount] = useState(0);
  const [isConfirmingAutoMerge, setIsConfirmingAutoMerge] = useState(false);

  const windowDays = Number(windowText);
  const isWindowValid =
    windowText.trim() !== '' &&
    Number.isInteger(windowDays) &&
    windowDays >= 0 &&
    windowDays <= MAX_WINDOW_DAYS;

  const accountsById = new Map(accounts.map(account => [account.id, account]));

  function notifyError(message: string, error: unknown) {
    dispatch(
      addNotification({
        notification: {
          type: 'error',
          message: `${message} ${error instanceof Error ? error.message : String(error)}`,
        },
      }),
    );
  }

  async function search(options: SearchOptions, dismissedKeys: string[]) {
    setIsSearching(true);
    try {
      const [found, count] = await Promise.all([
        send('transactions-find-duplicates', {
          ...options,
          dismissed: dismissedKeys,
        }),
        send('transactions-count-auto-merges', { dismissed: dismissedKeys }),
      ]);
      setGroups(found);
      setAutoMergeCount(count);
      setIsConfirmingAutoMerge(false);
    } catch (error) {
      notifyError(t('Could not search for duplicates.'), error);
    } finally {
      setIsSearching(false);
    }
  }

  useEffect(() =>
    listen('undo-event', () => {
      if (submitted) {
        void search(submitted, dismissed);
      }
    }),
  );

  function onSubmit() {
    if (!isWindowValid) {
      return;
    }
    const options: SearchOptions = {
      windowDays,
      excludeBothImported,
      grouping,
      includeDismissed,
    };
    setSubmitted(options);
    void search(options, dismissed);
  }

  async function onMerge(group: DuplicateGroup) {
    setBusyGroupId(group.id);
    try {
      // Oldest first, carrying the kept one forward: the order group.keepId
      // was predicted with
      const [first, ...rest] = group.transactions;
      let keptId = first.id;
      for (const trans of rest) {
        keptId = await send('transactions-merge', [
          { id: keptId },
          { id: trans.id },
        ]);
      }
    } catch (error) {
      notifyError(t('Could not merge these transactions.'), error);
    } finally {
      setBusyGroupId(null);
    }
    if (submitted) {
      await search(submitted, dismissed);
    }
  }

  async function onAutoMerge() {
    setBusyGroupId('auto-merge');
    try {
      const { merged } = await send('transactions-auto-merge', { dismissed });
      dispatch(
        addNotification({
          notification: {
            type: 'message',
            message: t(
              'Exact duplicates merged: {{count}}. Press Ctrl+Z to undo them all.',
              { count: merged },
            ),
          },
        }),
      );
    } catch (error) {
      notifyError(t('Could not merge the exact duplicates.'), error);
    } finally {
      setBusyGroupId(null);
    }
    if (submitted) {
      await search(submitted, dismissed);
    }
  }

  function saveDismissed(keys: string[]) {
    setDismissedPref(JSON.stringify(keys));
    if (submitted) {
      void search(submitted, keys);
    }
  }

  function onDismiss(group: DuplicateGroup) {
    saveDismissed([...new Set([...dismissed, ...group.pairKeys])]);
  }

  function onRestore(group: DuplicateGroup) {
    const restored = new Set(group.pairKeys);
    saveDismissed(dismissed.filter(key => !restored.has(key)));
  }

  const visibleCount = groups?.filter(group => !group.dismissed).length ?? 0;

  return (
    <Page header={t('Duplicates')}>
      <View style={{ flex: 1, minHeight: 0, gap: spacing.lg }}>
        <form
          onSubmit={e => {
            e.preventDefault();
            onSubmit();
          }}
        >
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
            <View style={fieldStyle}>
              <label htmlFor={`${id}-window`}>
                <Trans>Dates within ±</Trans>
              </label>
              <Input
                id={`${id}-window`}
                type="number"
                min={0}
                max={MAX_WINDOW_DAYS}
                value={windowText}
                onChangeValue={setWindowText}
                style={{ width: 64 }}
                aria-invalid={!isWindowValid}
              />
              <Text>
                <Trans>days</Trans>
              </Text>
            </View>

            <View style={fieldStyle}>
              <Checkbox
                id={`${id}-imported`}
                checked={excludeBothImported}
                onChange={e => setExcludeBothImported(e.target.checked)}
              />
              <label htmlFor={`${id}-imported`}>
                <Trans>
                  Skip pairs that were both imported with different bank IDs
                </Trans>
              </label>
            </View>

            <View style={fieldStyle}>
              <label htmlFor={`${id}-grouping`}>
                <Trans>Show as</Trans>
              </label>
              <Select
                id={`${id}-grouping`}
                value={grouping}
                onChange={setGrouping}
                options={[
                  ['pairs', t('Pairs')],
                  ['groups', t('Groups')],
                ]}
              />
            </View>

            <View style={fieldStyle}>
              <Checkbox
                id={`${id}-dismissed`}
                checked={includeDismissed}
                onChange={e => setIncludeDismissed(e.target.checked)}
              />
              <label htmlFor={`${id}-dismissed`}>
                <Trans>Show pairs marked as not duplicates</Trans>
              </label>
            </View>

            <View style={{ flex: 1 }} />
            <Button
              type="submit"
              variant="primary"
              isDisabled={!isWindowValid || isSearching}
            >
              <Trans>Find duplicates</Trans>
            </Button>
          </View>
          {!isWindowValid && (
            <Text style={{ color: theme.errorText, marginTop: spacing.xs }}>
              <Trans>
                Enter a whole number of days from 0 to{' '}
                {{ max: MAX_WINDOW_DAYS }}.
              </Trans>
            </Text>
          )}
        </form>

        {submitted && autoMergeCount > 0 && (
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
              {isConfirmingAutoMerge ? (
                <Trans count={autoMergeCount}>
                  Merge all exact duplicates ({{ count: autoMergeCount }})? You
                  can undo them all with Ctrl+Z.
                </Trans>
              ) : (
                <Trans count={autoMergeCount}>
                  Exact duplicates that can be merged automatically:{' '}
                  {{ count: autoMergeCount }}. These have the same account,
                  date, payee name (ignoring extra spaces) and amount, no
                  conflicting category, notes, schedule or bank data, and the
                  removed one is never reconciled.
                </Trans>
              )}
            </Text>
            {isConfirmingAutoMerge ? (
              <>
                <Button
                  isDisabled={busyGroupId !== null}
                  onPress={() => setIsConfirmingAutoMerge(false)}
                >
                  <Trans>Cancel</Trans>
                </Button>
                <Button
                  variant="primary"
                  isDisabled={busyGroupId !== null || isSearching}
                  onPress={() => void onAutoMerge()}
                >
                  <Trans>Merge them</Trans>
                </Button>
              </>
            ) : (
              <Button
                variant="primary"
                isDisabled={busyGroupId !== null || isSearching}
                onPress={() => setIsConfirmingAutoMerge(true)}
              >
                <Trans count={autoMergeCount}>
                  Auto-merge {{ count: autoMergeCount }}
                </Trans>
              </Button>
            )}
          </View>
        )}

        {groups === null ? (
          <Text style={{ color: theme.pageTextSubdued }}>
            <Trans>
              Choose how to match transactions, then press Find duplicates.
            </Trans>
          </Text>
        ) : groups.length === 0 ? (
          <Text style={{ color: theme.pageTextSubdued }}>
            {isSearching ? (
              <Trans>Searching…</Trans>
            ) : (
              <Trans>No possible duplicates found.</Trans>
            )}
          </Text>
        ) : (
          <>
            <Text style={{ color: theme.pageTextSubdued }}>
              <Trans count={visibleCount}>
                {{ count: visibleCount }} possible duplicates. Merging keeps the
                highlighted transaction and fills its empty fields from the
                others.
              </Trans>
            </Text>
            <View
              style={{
                flex: 1,
                minHeight: 0,
                overflowY: 'auto',
                gap: spacing.md,
                paddingBottom: spacing.lg,
              }}
            >
              {groups.map(group => (
                <DuplicateGroupCard
                  key={group.id}
                  group={group}
                  accountsById={accountsById}
                  payeesById={payeesById}
                  categoriesById={categories?.list ?? {}}
                  dateFormat={dateFormat}
                  isBusy={busyGroupId !== null || isSearching}
                  onMerge={onMerge}
                  onDismiss={onDismiss}
                  onRestore={onRestore}
                />
              ))}
            </View>
          </>
        )}
      </View>
    </Page>
  );
}

function parseDismissed(raw: string | undefined): string[] {
  if (!raw) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((key): key is string => typeof key === 'string')
      : [];
  } catch {
    return [];
  }
}
