import { ArrowDownLeft, ArrowUpRight, ReceiptText } from 'lucide-react';
import Avatar from './Avatar';
import { formatINRFromPaise, formatShortDate } from '../utils/money';

export default function ExpenseItem({ expense, currentUserId, groupName, onOpen }) {
  const payer = expense.paidBy;
  const payerId = String(payer?._id || payer || '');
  const paidByMe = payerId === String(currentUserId);
  const title = expense.description || 'Untitled expense';

  const Wrapper = onOpen ? 'button' : 'div';
  return (
    <Wrapper type={onOpen ? 'button' : undefined} className={`expense-row ${onOpen ? 'expense-row-button' : ''}`} onClick={onOpen}>
      <div className="expense-kind-icon"><ReceiptText size={18} /></div>
      <div className="expense-main">
        <strong>{title}</strong>
        <span>{groupName || 'Group expense'} · {paidByMe ? 'Paid by you' : `Paid by ${payer?.name || 'a member'}`}</span>
      </div>
      <div className="expense-meta">
        <strong className="expense-amount">{formatINRFromPaise(expense.totalPaise)}</strong>
        <span>{formatShortDate(expense.createdAt)}</span>
      </div>
      <span className={`expense-direction ${paidByMe ? 'direction-in' : 'direction-out'}`}>
        {paidByMe ? <ArrowDownLeft size={15} /> : <ArrowUpRight size={15} />}
      </span>
    </Wrapper>
  );
}
