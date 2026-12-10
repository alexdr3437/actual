import { useId, useState } from 'react';
import type { ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { Button } from '@actual-app/components/button';
import {
  SvgCheveronDown,
  SvgCheveronRight,
} from '@actual-app/components/icons/v1';
import { Select } from '@actual-app/components/select';
import { Text } from '@actual-app/components/text';
import { theme } from '@actual-app/components/theme';
import { spacing } from '@actual-app/components/tokens';
import { View } from '@actual-app/components/view';
import type {
  ReceiptTransaction,
  ReceiptView,
} from '@actual-app/core/server/receipts/receipts';
import * as monthUtils from '@actual-app/core/shared/months';
import type { AccountEntity } from '@actual-app/core/types/models';

import { FinancialText } from '#components/FinancialText';
import { useFormat } from '#hooks/useFormat';
import { useNavigate } from '#hooks/useNavigate';

import { ReceiptItems } from './ReceiptItems';

type ReceiptCardProps = {
  receipt: ReceiptView;
  accounts: AccountEntity[];
  dateFormat: string;
  isBusy: boolean;
  onLink: (transactionId: string) => void;
  onAddTransaction: (accountId: string) => void;
  onUnlink: () => void;
  onIgnore: () => void;
  onRestore: () => void;
};

export function ReceiptCard({
  receipt,
  accounts,
  dateFormat,
  isBusy,
  onLink,
  onAddTransaction,
  onUnlink,
  onIgnore,
  onRestore,
}: ReceiptCardProps) {
  const { t } = useTranslation();
  const id = useId();
  const format = useFormat();
  const navigate = useNavigate();
  const [isOpen, setIsOpen] = useState(false);
  const [isAdding, setIsAdding] = useState(false);
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? '');

  const isDeleted = receipt.status === 'linked' && !receipt.transaction;
  const canLink = receipt.status === 'waiting' || isDeleted;
  const unknown = new Set(receipt.unknown_categories);
  const hasNames = receipt.items.some(item => item.name);
  const formatDate = (date: string) => monthUtils.format(date, dateFormat);

  let status: ReactNode;
  if (isDeleted) {
    status = (
      <Text style={{ color: theme.errorText }}>
        <Trans>The linked transaction was deleted</Trans>
      </Text>
    );
  } else if (receipt.status === 'linked') {
    status = (
      <Text style={{ color: theme.noticeTextLight }}>
        <Trans>Linked</Trans>
        {receipt.linked_at &&
          ` · ${formatDate(receipt.linked_at.slice(0, 10))}`}
      </Text>
    );
  } else if (receipt.status === 'ignored') {
    status = (
      <Text style={{ color: theme.pageTextSubdued }}>
        <Trans>Ignored</Trans>
      </Text>
    );
  } else if (receipt.candidates.length === 0) {
    status = (
      <Text style={{ color: theme.pageTextSubdued }}>
        <Trans>Waiting for its transaction</Trans>
      </Text>
    );
  } else {
    status = (
      <Text style={{ color: theme.warningText }}>
        <Trans count={receipt.candidates.length}>
          Possible transactions: {{ count: receipt.candidates.length }}
        </Trans>
      </Text>
    );
  }

  return (
    <View
      style={{
        flexShrink: 0,
        border: `1px solid ${theme.tableBorder}`,
        borderRadius: 6,
        backgroundColor: theme.tableBackground,
        overflow: 'hidden',
      }}
    >
      <Button
        variant="bare"
        aria-expanded={isOpen}
        aria-label={t('{{payee}}, {{date}}: show the items', {
          payee: receipt.payee,
          date: formatDate(receipt.date),
        })}
        onPress={() => setIsOpen(open => !open)}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'flex-start',
          flexWrap: 'wrap',
          gap: spacing.md,
          padding: spacing.md,
          borderRadius: 0,
          textAlign: 'left',
          backgroundColor: theme.tableHeaderBackground,
        }}
      >
        {isOpen ? (
          <SvgCheveronDown width={12} height={12} />
        ) : (
          <SvgCheveronRight width={12} height={12} />
        )}
        <Text style={{ width: 90 }}>{formatDate(receipt.date)}</Text>
        <Text style={{ fontWeight: 600, minWidth: 160 }}>{receipt.payee}</Text>
        <FinancialText style={{ fontWeight: 600, width: 80 }}>
          {format(-receipt.amount, 'financial')}
        </FinancialText>
        <Text style={{ flex: 1, minWidth: 200, color: theme.pageTextSubdued }}>
          {hasNames
            ? t('{{count}} items', { count: receipt.items.length })
            : null}
          {hasNames && ' · '}
          {receipt.lines.map((line, index) => (
            <span key={index}>
              {index > 0 && ', '}
              <span
                style={
                  line.category && unknown.has(line.category)
                    ? { color: theme.errorText }
                    : undefined
                }
              >
                {line.category ?? t('Uncategorized')}
                {line.category && unknown.has(line.category) && '?'}
              </span>
            </span>
          ))}
        </Text>
        {status}
      </Button>

      {isOpen && <ReceiptItems receipt={receipt} />}

      {receipt.status === 'linked' && receipt.transaction && (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing.md,
            padding: spacing.md,
          }}
        >
          <TransactionSummary
            transaction={receipt.transaction}
            formatDate={formatDate}
          />
          <Button
            variant="bare"
            onPress={() =>
              navigate(`/accounts/${receipt.transaction?.account}`)
            }
          >
            <Trans>Open account</Trans>
          </Button>
          <Button isDisabled={isBusy} onPress={onUnlink}>
            <Trans>Unlink</Trans>
          </Button>
        </View>
      )}

      {canLink &&
        receipt.candidates.map(candidate => (
          <View
            key={candidate.id}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: spacing.md,
              padding: spacing.md,
              borderTop: `1px solid ${theme.tableBorder}`,
            }}
          >
            <TransactionSummary
              transaction={candidate}
              formatDate={formatDate}
            />
            <Button
              variant="primary"
              isDisabled={isBusy}
              onPress={() => onLink(candidate.id)}
            >
              <Trans>Link</Trans>
            </Button>
          </View>
        ))}

      {(canLink || receipt.status === 'ignored') && (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: spacing.md,
            padding: spacing.md,
            borderTop: `1px solid ${theme.tableBorder}`,
          }}
        >
          {canLink && receipt.candidates.length === 0 && (
            <Text style={{ flex: 1, color: theme.pageTextSubdued }}>
              <Trans>
                No transaction with this amount within a week of the receipt
                yet.
              </Trans>
            </Text>
          )}
          <View style={{ flex: 1 }} />
          {receipt.status === 'ignored' ? (
            <Button isDisabled={isBusy} onPress={onRestore}>
              <Trans>Show again</Trans>
            </Button>
          ) : isAdding ? (
            <>
              <label htmlFor={`${id}-account`}>
                <Trans>Add to</Trans>
              </label>
              <Select
                id={`${id}-account`}
                value={accountId}
                onChange={setAccountId}
                options={accounts.map(account => [account.id, account.name])}
              />
              <Button onPress={() => setIsAdding(false)}>
                <Trans>Cancel</Trans>
              </Button>
              <Button
                variant="primary"
                isDisabled={isBusy || !accountId}
                onPress={() => {
                  setIsAdding(false);
                  onAddTransaction(accountId);
                }}
              >
                <Trans>Add transaction</Trans>
              </Button>
            </>
          ) : (
            <>
              <Button isDisabled={isBusy} onPress={() => setIsAdding(true)}>
                <Trans>Add as transaction…</Trans>
              </Button>
              <Button isDisabled={isBusy} onPress={onIgnore}>
                <Trans>Ignore</Trans>
              </Button>
            </>
          )}
        </View>
      )}
    </View>
  );
}

function TransactionSummary({
  transaction,
  formatDate,
}: {
  transaction: ReceiptTransaction;
  formatDate: (date: string) => string;
}) {
  const { t } = useTranslation();
  return (
    <View
      style={{
        flex: 1,
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: spacing.md,
      }}
    >
      <Text style={{ width: 90 }}>{formatDate(transaction.date)}</Text>
      <Text style={{ width: 140, fontWeight: 600 }}>
        {transaction.account_name}
      </Text>
      <View style={{ width: 200 }}>
        <Text>{transaction.payee_name ?? ''}</Text>
        {transaction.imported_payee &&
          transaction.imported_payee !== transaction.payee_name && (
            <Text style={{ fontSize: 11, color: theme.pageTextSubdued }}>
              {transaction.imported_payee}
            </Text>
          )}
      </View>
      <Text style={{ width: 140 }}>
        {transaction.is_parent ? t('Split') : (transaction.category_name ?? '')}
      </Text>
      <Text style={{ flex: 1, color: theme.pageTextSubdued }}>
        {transaction.notes ?? ''}
      </Text>
    </View>
  );
}
