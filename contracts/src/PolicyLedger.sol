// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title PolicyLedger
/// @notice On-chain spend policy + receipt ledger for a dual-rail (x402 + card)
/// agent. `reserve()` is the budget gate, checked before any money moves on
/// either rail; `finalize()` records what actually happened and never
/// reverts, so a receipt can never be blocked by the chain after the money
/// has already moved (see PRD §6).
contract PolicyLedger {
    enum Rail {
        X402,
        CARD
    }

    enum Outcome {
        APPROVED,
        DECLINED,
        SETTLED,
        REFUNDED
    }

    struct Policy {
        address operator;
        uint256 budgetCents;
        uint256 spentCents;
        uint256 reservedCents;
        uint64 expiresAt;
        bool exists;
        uint16[] allowedMccs;
    }

    struct Reservation {
        bytes32 taskId;
        uint256 amountCents;
        uint16 mcc;
        string payeeLabel;
        bool exists;
        bool active;
    }

    mapping(bytes32 => Policy) private policies;
    mapping(bytes32 => uint256) private seqCounters; // taskId => next receipt seq
    mapping(uint256 => Reservation) private reservations; // global reservationId => Reservation
    uint256 private nextReservationId = 1;

    event PolicyCommitted(
        bytes32 indexed taskId,
        address indexed operator,
        uint256 budgetCents,
        uint16[] allowedMccs,
        uint64 expiresAt,
        string intent
    );

    event Reserved(
        bytes32 indexed taskId, uint256 indexed reservationId, uint256 amountCents, uint16 mcc, string payeeLabel
    );

    event ReceiptRecorded(
        bytes32 indexed taskId,
        uint256 indexed seq,
        Rail rail,
        Outcome outcome,
        uint256 amountCents,
        bytes32 payeeHash,
        string payeeLabel,
        uint16 mcc,
        uint256 spentToDate,
        string detail
    );

    /// @dev Fires when a finalized amount exceeds its reservation (Rain's 1.2x
    /// hold ceiling case, PRD §6). spentCents saturates at budgetCents; this
    /// event is the honest record of the difference. Not a failure mode —
    /// the ledger never lies about money that actually moved.
    event BudgetOverage(bytes32 indexed taskId, uint256 indexed reservationId, uint256 overageCents);

    error PolicyAlreadyExists(bytes32 taskId);
    error PolicyNotFound(bytes32 taskId);
    error NotOperator(address caller, address operator);
    error PolicyExpired(bytes32 taskId, uint64 expiresAt);
    error BudgetExceeded(bytes32 taskId, uint256 requested, uint256 available);
    error ReservationNotFound(uint256 reservationId);
    error ReservationTaskMismatch(uint256 reservationId, bytes32 expectedTaskId);
    error ReservationNotActive(uint256 reservationId);

    /// @notice Commits an operator's spend policy on-chain before the agent
    /// takes any action. Reverts if `taskId` already has a policy — policies
    /// are write-once.
    function commitPolicy(
        bytes32 taskId,
        uint256 budgetCents,
        uint16[] calldata allowedMccs,
        uint64 expiresAt,
        string calldata intent
    ) external {
        if (policies[taskId].exists) revert PolicyAlreadyExists(taskId);

        Policy storage p = policies[taskId];
        p.operator = msg.sender;
        p.budgetCents = budgetCents;
        p.expiresAt = expiresAt;
        p.exists = true;
        for (uint256 i = 0; i < allowedMccs.length; i++) {
            p.allowedMccs.push(allowedMccs[i]);
        }

        emit PolicyCommitted(taskId, msg.sender, budgetCents, allowedMccs, expiresAt, intent);
    }

    /// @notice The budget gate. Reverts if the policy doesn't exist, the
    /// caller isn't the operator, the policy has expired, or the requested
    /// amount would push committed spend (settled + held) over budget.
    /// Deliberately does NOT check MCC — an out-of-category purchase must
    /// still reach Rain so the card network can decline it (PRD §9); MCC is
    /// recorded here purely as receipt metadata.
    function reserve(bytes32 taskId, uint256 amountCents, uint16 mcc, string calldata payeeLabel)
        external
        returns (uint256 reservationId)
    {
        Policy storage p = policies[taskId];
        if (!p.exists) revert PolicyNotFound(taskId);
        if (msg.sender != p.operator) revert NotOperator(msg.sender, p.operator);
        if (block.timestamp > p.expiresAt) revert PolicyExpired(taskId, p.expiresAt);

        uint256 committed = p.spentCents + p.reservedCents + amountCents;
        if (committed > p.budgetCents) {
            uint256 available = p.budgetCents > (p.spentCents + p.reservedCents)
                ? p.budgetCents - (p.spentCents + p.reservedCents)
                : 0;
            revert BudgetExceeded(taskId, amountCents, available);
        }

        reservationId = nextReservationId++;
        reservations[reservationId] = Reservation({
            taskId: taskId,
            amountCents: amountCents,
            mcc: mcc,
            payeeLabel: payeeLabel,
            exists: true,
            active: true
        });
        p.reservedCents += amountCents;

        emit Reserved(taskId, reservationId, amountCents, mcc, payeeLabel);
    }

    /// @notice Records what actually happened to a reservation. Never
    /// reverts on business outcomes (a reservation resolving DECLINED,
    /// SETTLED at a different amount than reserved, etc.) — only on
    /// malformed calls (unknown reservation, wrong task, double-finalize).
    /// `rail` is inferred from `mcc`: x402 receipts carry mcc 0, card
    /// receipts carry a real 4-digit MCC (see PRD §9 router contract).
    function finalize(bytes32 taskId, uint256 reservationId, Outcome outcome, uint256 finalAmountCents, string calldata detail)
        external
    {
        Policy storage p = policies[taskId];
        if (!p.exists) revert PolicyNotFound(taskId);

        Reservation storage r = reservations[reservationId];
        if (!r.exists) revert ReservationNotFound(reservationId);
        if (r.taskId != taskId) revert ReservationTaskMismatch(reservationId, taskId);

        Rail rail = r.mcc == 0 ? Rail.X402 : Rail.CARD;

        if (outcome == Outcome.REFUNDED) {
            // Refunds return money already spent — not tied to an open
            // reservation, exempt from budget/expiry checks, never blocked.
            p.spentCents = p.spentCents > finalAmountCents ? p.spentCents - finalAmountCents : 0;
        } else {
            if (!r.active) revert ReservationNotActive(reservationId);
            r.active = false;
            p.reservedCents -= r.amountCents;

            if (outcome == Outcome.SETTLED) {
                uint256 newSpent = p.spentCents + finalAmountCents;
                if (newSpent > p.budgetCents) {
                    emit BudgetOverage(taskId, reservationId, newSpent - p.budgetCents);
                    p.spentCents = p.budgetCents;
                } else {
                    p.spentCents = newSpent;
                }
            }
            // DECLINED and APPROVED: hold released, spentCents untouched.
        }

        uint256 seq = ++seqCounters[taskId];
        emit ReceiptRecorded(
            taskId,
            seq,
            rail,
            outcome,
            finalAmountCents,
            keccak256(bytes(r.payeeLabel)),
            r.payeeLabel,
            r.mcc,
            p.spentCents,
            detail
        );
    }

    function getPolicy(bytes32 taskId) external view returns (Policy memory) {
        return policies[taskId];
    }

    function isAllowedMcc(bytes32 taskId, uint16 mcc) public view returns (bool) {
        Policy storage p = policies[taskId];
        if (p.allowedMccs.length == 0) return true; // empty = unrestricted
        for (uint256 i = 0; i < p.allowedMccs.length; i++) {
            if (p.allowedMccs[i] == mcc) return true;
        }
        return false;
    }
}
