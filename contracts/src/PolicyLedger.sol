// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title PolicyLedger (v2)
/// @notice On-chain spend policy + receipt ledger for a dual-rail (x402 + card)
/// agent. `reserve()` is the budget gate, checked before any money moves on
/// either rail; `finalize()` records what actually happened and never
/// reverts, so a receipt can never be blocked by the chain after the money
/// has already moved (see PRD §6).
///
/// v2 adds optional per-category (per-MCC) sub-budgets on top of the
/// existing aggregate budget, for a multi-category run (e.g. "$30 dining /
/// $20 drinks / $15 events" inside an overall $80 cap). The aggregate budget
/// remains mandatory and is always enforced, independent of category caps —
/// the chain must never have an "uncapped" mode, since a soft/off budget
/// gate would defeat the entire point of committing a policy on-chain before
/// the agent acts. `categoryCaps` is a purely additive, optional constraint:
/// an MCC with no explicit cap is gated only by the aggregate (identical to
/// v1's flat-budget behavior for every MCC), and an empty `categoryCaps`
/// array reproduces v1's "unrestricted category, flat budget" mode exactly.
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

    /// @notice One category's MCC + spending ceiling, as passed to `commitPolicy`.
    struct CategoryCap {
        uint16 mcc;
        uint256 capCents;
    }

    struct Policy {
        address operator;
        uint256 budgetCents;
        uint256 spentCents;
        uint256 reservedCents;
        uint64 expiresAt;
        bool exists;
        /// @dev MCCs that carry an explicit category cap. Empty = no category
        /// restriction (every MCC gated by the aggregate budget only, same as
        /// v1). Non-empty = whitelist: `isAllowedMcc` is true only for MCCs
        /// in this list, matching v1's `allowedMccs` semantics one-for-one.
        uint16[] categoryMccs;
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
    mapping(bytes32 => mapping(uint16 => bool)) private hasCategoryCap;
    mapping(bytes32 => mapping(uint16 => uint256)) private categoryCapCents;
    mapping(bytes32 => mapping(uint16 => uint256)) private categorySpentCents;
    mapping(bytes32 => mapping(uint16 => uint256)) private categoryReservedCents;
    mapping(bytes32 => uint256) private seqCounters; // taskId => next receipt seq
    mapping(uint256 => Reservation) private reservations; // global reservationId => Reservation
    uint256 private nextReservationId = 1;

    event PolicyCommitted(
        bytes32 indexed taskId,
        address indexed operator,
        uint256 budgetCents,
        uint16[] categoryMccs,
        uint256[] categoryCapCents,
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

    /// @dev The per-category analogue of `BudgetOverage`, fired independently
    /// when a settled amount pushes a capped category's spend past its own
    /// cap (categorySpentCents saturates at categoryCapCents the same way).
    event CategoryBudgetOverage(
        bytes32 indexed taskId, uint256 indexed reservationId, uint16 mcc, uint256 overageCents
    );

    error PolicyAlreadyExists(bytes32 taskId);
    error PolicyNotFound(bytes32 taskId);
    error NotOperator(address caller, address operator);
    error PolicyExpired(bytes32 taskId, uint64 expiresAt);
    error BudgetExceeded(bytes32 taskId, uint256 requested, uint256 available);
    error CategoryBudgetExceeded(bytes32 taskId, uint16 mcc, uint256 requested, uint256 available);
    error DuplicateCategoryMcc(bytes32 taskId, uint16 mcc);
    error ReservationNotFound(uint256 reservationId);
    error ReservationTaskMismatch(uint256 reservationId, bytes32 expectedTaskId);
    error ReservationNotActive(uint256 reservationId);

    /// @notice Commits an operator's spend policy on-chain before the agent
    /// takes any action. Reverts if `taskId` already has a policy — policies
    /// are write-once. `categoryCaps` is optional: pass an empty array for a
    /// flat, category-unrestricted budget (v1's only mode); pass one entry
    /// per category to sub-cap spend within specific MCCs while the
    /// aggregate `budgetCents` continues to bound the policy as a whole.
    function commitPolicy(
        bytes32 taskId,
        uint256 budgetCents,
        CategoryCap[] calldata categoryCaps,
        uint64 expiresAt,
        string calldata intent
    ) external {
        if (policies[taskId].exists) revert PolicyAlreadyExists(taskId);

        Policy storage p = policies[taskId];
        p.operator = msg.sender;
        p.budgetCents = budgetCents;
        p.expiresAt = expiresAt;
        p.exists = true;

        uint16[] memory mccs = new uint16[](categoryCaps.length);
        uint256[] memory capCents = new uint256[](categoryCaps.length);
        for (uint256 i = 0; i < categoryCaps.length; i++) {
            uint16 mcc = categoryCaps[i].mcc;
            if (hasCategoryCap[taskId][mcc]) revert DuplicateCategoryMcc(taskId, mcc);
            hasCategoryCap[taskId][mcc] = true;
            categoryCapCents[taskId][mcc] = categoryCaps[i].capCents;
            p.categoryMccs.push(mcc);
            mccs[i] = mcc;
            capCents[i] = categoryCaps[i].capCents;
        }

        emit PolicyCommitted(taskId, msg.sender, budgetCents, mccs, capCents, expiresAt, intent);
    }

    /// @notice The budget gate. Reverts if the policy doesn't exist, the
    /// caller isn't the operator, the policy has expired, the requested
    /// amount would push committed spend (settled + held) over the aggregate
    /// budget, or — when `mcc` carries an explicit category cap — over that
    /// category's own committed spend. Deliberately does NOT check MCC
    /// *membership* against the category whitelist — an out-of-category
    /// purchase must still reach Rain so the card network can decline it
    /// (PRD §9); MCC is recorded here purely as receipt metadata and, when
    /// capped, as a second budget dimension.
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

        if (hasCategoryCap[taskId][mcc]) {
            uint256 catSpent = categorySpentCents[taskId][mcc];
            uint256 catReserved = categoryReservedCents[taskId][mcc];
            uint256 catCommitted = catSpent + catReserved + amountCents;
            uint256 catCap = categoryCapCents[taskId][mcc];
            if (catCommitted > catCap) {
                uint256 catAvailable = catCap > (catSpent + catReserved) ? catCap - (catSpent + catReserved) : 0;
                revert CategoryBudgetExceeded(taskId, mcc, amountCents, catAvailable);
            }
            categoryReservedCents[taskId][mcc] += amountCents;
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
    function finalize(
        bytes32 taskId,
        uint256 reservationId,
        Outcome outcome,
        uint256 finalAmountCents,
        string calldata detail
    ) external {
        Policy storage p = policies[taskId];
        if (!p.exists) revert PolicyNotFound(taskId);

        Reservation storage r = reservations[reservationId];
        if (!r.exists) revert ReservationNotFound(reservationId);
        if (r.taskId != taskId) revert ReservationTaskMismatch(reservationId, taskId);

        bool capped = hasCategoryCap[taskId][r.mcc];

        if (outcome == Outcome.REFUNDED) {
            // Refunds return money already spent — not tied to an open
            // reservation, exempt from budget/expiry checks, never blocked.
            p.spentCents = p.spentCents > finalAmountCents ? p.spentCents - finalAmountCents : 0;
            if (capped) _refundCategory(taskId, r.mcc, finalAmountCents);
        } else {
            if (!r.active) revert ReservationNotActive(reservationId);
            r.active = false;
            p.reservedCents -= r.amountCents;
            if (capped) categoryReservedCents[taskId][r.mcc] -= r.amountCents;

            if (outcome == Outcome.SETTLED) {
                _settleAggregate(p, taskId, reservationId, finalAmountCents);
                if (capped) _settleCategory(taskId, r.mcc, reservationId, finalAmountCents);
            }
            // DECLINED and APPROVED: hold released, spentCents untouched.
        }

        _emitReceipt(taskId, r, outcome, finalAmountCents, p.spentCents, detail);
    }

    function _settleAggregate(Policy storage p, bytes32 taskId, uint256 reservationId, uint256 finalAmountCents)
        private
    {
        uint256 newSpent = p.spentCents + finalAmountCents;
        if (newSpent > p.budgetCents) {
            emit BudgetOverage(taskId, reservationId, newSpent - p.budgetCents);
            p.spentCents = p.budgetCents;
        } else {
            p.spentCents = newSpent;
        }
    }

    function _settleCategory(bytes32 taskId, uint16 mcc, uint256 reservationId, uint256 finalAmountCents) private {
        uint256 catCap = categoryCapCents[taskId][mcc];
        uint256 catNewSpent = categorySpentCents[taskId][mcc] + finalAmountCents;
        if (catNewSpent > catCap) {
            emit CategoryBudgetOverage(taskId, reservationId, mcc, catNewSpent - catCap);
            categorySpentCents[taskId][mcc] = catCap;
        } else {
            categorySpentCents[taskId][mcc] = catNewSpent;
        }
    }

    function _refundCategory(bytes32 taskId, uint16 mcc, uint256 finalAmountCents) private {
        uint256 catSpent = categorySpentCents[taskId][mcc];
        categorySpentCents[taskId][mcc] = catSpent > finalAmountCents ? catSpent - finalAmountCents : 0;
    }

    function _emitReceipt(
        bytes32 taskId,
        Reservation storage r,
        Outcome outcome,
        uint256 finalAmountCents,
        uint256 spentToDate,
        string calldata detail
    ) private {
        Rail rail = r.mcc == 0 ? Rail.X402 : Rail.CARD;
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
            spentToDate,
            detail
        );
    }

    function getPolicy(bytes32 taskId) external view returns (Policy memory) {
        return policies[taskId];
    }

    /// @notice Category cap detail for one MCC under one task: the cap
    /// itself, whether it's explicitly set at all, and its current
    /// spent/reserved standing. `isCapped == false` means this MCC is gated
    /// only by the aggregate budget (either the policy is fully
    /// unrestricted, or this particular MCC just isn't one of the capped
    /// categories).
    function getCategoryCap(bytes32 taskId, uint16 mcc)
        external
        view
        returns (uint256 capCents, bool isCapped, uint256 spentCents, uint256 reservedCents)
    {
        return (
            categoryCapCents[taskId][mcc],
            hasCategoryCap[taskId][mcc],
            categorySpentCents[taskId][mcc],
            categoryReservedCents[taskId][mcc]
        );
    }

    function getCategoryMccs(bytes32 taskId) external view returns (uint16[] memory) {
        return policies[taskId].categoryMccs;
    }

    function isAllowedMcc(bytes32 taskId, uint16 mcc) public view returns (bool) {
        Policy storage p = policies[taskId];
        if (p.categoryMccs.length == 0) return true; // no category restriction
        return hasCategoryCap[taskId][mcc];
    }
}
