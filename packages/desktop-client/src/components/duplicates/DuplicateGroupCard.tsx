import type { ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { Button } from '@actual-app/components/button';
import { Text } from '@actual-app/components/text';
import { theme } from '@actual-app/components/theme';
import { spacing } from '@actual-app/components/tokens';
import { View } from '@actual-app/components/view';
import type { DuplicateGroup } from '@actual-app/core/server/transactions/duplicates';
import * as monthUtils from '@actual-app/core/shared/months';
import type {
  AccountEntity,
  CategoryEntity,
  PayeeEntity,
  TransactionEntity,
} from '@actual-app/core/types/models';

import { FinancialText } from '#components/FinancialText';
import { useFormat } from '#hooks/useFormat';

type DuplicateGroupCardProps = {
  group: DuplicateGroup;
  accountsById: Map<string, AccountEntity>;
  payeesById: Record<string, PayeeEntity>;
  categoriesById: Record<string, CategoryEntity>;
  dateFormat: string;
  isBusy: boolean;
  onMerge: (group: DuplicateGroup) => void;
  onDismiss: (group: DuplicateGroup) => void;
  onRestore: (group: DuplicateGroup) => void;
};

export function DuplicateGroupCard({
  group,
  accountsById,
  payeesById,
  categoriesById,
  dateFormat,
  isBusy,
  onMerge,
  onDismiss,
  onRestore,
}: DuplicateGroupCardProps) {
  const { t } = useTranslation();
  const format = useFormat();
  const [first] = group.transactions;
  const account = accountsById.get(first.account);

  function payeeLabel(trans: TransactionEntity): string {
    const payee = trans.payee ? payeesById[trans.payee] : undefined;
    if (payee?.transfer_acct) {
      const target = accountsById.get(payee.transfer_acct);
      return t('Transfer: {{account}}', { account: target?.name ?? '?' });
    }
    return payee?.name || trans.imported_payee || '';
  }

  function categoryLabel(trans: TransactionEntity): string {
    if (trans.is_parent) {
      return t('Split');
    }
    return trans.category ? (categoriesById[trans.category]?.name ?? '') : '';
  }

  function statusLabel(trans: TransactionEntity): string {
    if (trans.reconciled) {
      return t('Reconciled');
    }
    return trans.cleared ? t('Cleared') : t('Uncleared');
  }

  return (
    <View
      style={{
        border: `1px solid ${theme.tableBorder}`,
        borderRadius: 6,
        backgroundColor: theme.tableBackground,
        flexShrink: 0,
        opacity: group.dismissed ? 0.6 : 1,
      }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.md,
          padding: `${spacing.sm}px ${spacing.md}px`,
          borderBottom: `1px solid ${theme.tableBorder}`,
          backgroundColor: theme.tableRowHeaderBackground,
          color: theme.tableRowHeaderText,
        }}
      >
        <Text style={{ fontWeight: 600 }}>
          {account?.name ?? first.account}
        </Text>
        <FinancialText style={{ fontWeight: 600 }}>
          {format(first.amount, 'financial')}
        </FinancialText>
        <Text>
          <Trans count={group.transactions.length}>
            {{ count: group.transactions.length }} transactions
          </Trans>
        </Text>
        {group.dismissed && (
          <Text style={{ fontStyle: 'italic' }}>
            <Trans>Marked as not a duplicate</Trans>
          </Text>
        )}
        <View style={{ flex: 1 }} />
        {group.dismissed ? (
          <Button isDisabled={isBusy} onPress={() => onRestore(group)}>
            <Trans>Show again</Trans>
          </Button>
        ) : (
          <>
            <Button isDisabled={isBusy} onPress={() => onDismiss(group)}>
              <Trans>Not a duplicate</Trans>
            </Button>
            <Button
              variant="primary"
              isDisabled={isBusy}
              onPress={() => onMerge(group)}
            >
              <Trans>Merge</Trans>
            </Button>
          </>
        )}
      </View>

      <Row isHeader>
        <Cell width={110}>
          <Trans>Date</Trans>
        </Cell>
        <Cell flex={2}>
          <Trans>Payee</Trans>
        </Cell>
        <Cell flex={1.5}>
          <Trans>Category</Trans>
        </Cell>
        <Cell flex={2}>
          <Trans>Notes</Trans>
        </Cell>
        <Cell width={90}>
          <Trans>Source</Trans>
        </Cell>
        <Cell width={90}>
          <Trans>Status</Trans>
        </Cell>
        <Cell width={60} />
      </Row>
      {group.transactions.map(trans => {
        const isKept = trans.id === group.keepId;
        const payee = payeeLabel(trans);
        return (
          <Row key={trans.id} isKept={isKept}>
            <Cell width={110}>{monthUtils.format(trans.date, dateFormat)}</Cell>
            <Cell flex={2}>
              {payee}
              {trans.imported_payee && trans.imported_payee !== payee && (
                <Text style={{ color: theme.pageTextSubdued, fontSize: 12 }}>
                  {trans.imported_payee}
                </Text>
              )}
            </Cell>
            <Cell flex={1.5}>{categoryLabel(trans)}</Cell>
            <Cell flex={2}>{trans.notes ?? ''}</Cell>
            <Cell width={90}>
              {trans.imported_id ? t('Imported') : t('Manual')}
            </Cell>
            <Cell width={90}>{statusLabel(trans)}</Cell>
            <Cell width={60}>
              {isKept && (
                <Text style={{ fontWeight: 600 }}>
                  <Trans>Kept</Trans>
                </Text>
              )}
            </Cell>
          </Row>
        );
      })}
    </View>
  );
}

function Row({
  isHeader = false,
  isKept = false,
  children,
}: {
  isHeader?: boolean;
  isKept?: boolean;
  children: ReactNode;
}) {
  return (
    <View
      style={{
        flexDirection: 'row',
        gap: spacing.md,
        padding: `${spacing.xs}px ${spacing.md}px`,
        color: isHeader ? theme.tableHeaderText : theme.tableText,
        fontSize: isHeader ? 12 : undefined,
        backgroundColor: isKept ? theme.tableRowBackgroundHighlight : undefined,
      }}
    >
      {children}
    </View>
  );
}

function Cell({
  width,
  flex,
  children,
}: {
  width?: number;
  flex?: number;
  children?: ReactNode;
}) {
  return (
    <View
      style={{
        ...(width ? { width, flexShrink: 0 } : { flex: flex ?? 1 }),
        minWidth: 0,
        overflowWrap: 'anywhere',
      }}
    >
      {children}
    </View>
  );
}
