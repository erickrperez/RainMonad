// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {PolicyLedger} from "../src/PolicyLedger.sol";

contract PolicyLedgerTest is Test {
    PolicyLedger ledger;
    address operator = address(0xA11CE);
    bytes32 taskId = keccak256("lunch-order");

    function setUp() public {
        ledger = new PolicyLedger();
    }

    function _emptyCaps() internal pure returns (PolicyLedger.CategoryCap[] memory) {
        return new PolicyLedger.CategoryCap[](0);
    }

    function _oneCap(uint16 mcc, uint256 capCents) internal pure returns (PolicyLedger.CategoryCap[] memory caps) {
        caps = new PolicyLedger.CategoryCap[](1);
        caps[0] = PolicyLedger.CategoryCap({mcc: mcc, capCents: capCents});
    }

    function _commitDefaultPolicy() internal {
        // Flat, category-unrestricted policy — v1's only mode, preserved via
        // an empty categoryCaps array.
        vm.prank(operator);
        ledger.commitPolicy(taskId, 8000, _emptyCaps(), uint64(block.timestamp + 2 hours), "lunch for design review");
    }

    // ---- Flat / v1-equivalent behavior -------------------------------

    function test_CommitPolicy_HappyPath() public {
        _commitDefaultPolicy();
        PolicyLedger.Policy memory p = ledger.getPolicy(taskId);
        assertEq(p.operator, operator);
        assertEq(p.budgetCents, 8000);
        assertEq(p.spentCents, 0);
        assertTrue(p.exists);
        assertTrue(ledger.isAllowedMcc(taskId, 5812));
        assertTrue(ledger.isAllowedMcc(taskId, 5732)); // unrestricted: every MCC allowed
    }

    function test_CommitPolicy_DuplicateTaskIdReverts() public {
        _commitDefaultPolicy();
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PolicyLedger.PolicyAlreadyExists.selector, taskId));
        ledger.commitPolicy(taskId, 1000, _emptyCaps(), uint64(block.timestamp + 1 hours), "second attempt");
    }

    function test_Reserve_NonOperatorReverts() public {
        _commitDefaultPolicy();
        address stranger = address(0xBEEF);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(PolicyLedger.NotOperator.selector, stranger, operator));
        ledger.reserve(taskId, 100, 5812, "Sunrise Deli");
    }

    function test_Reserve_ExpiredPolicyReverts() public {
        _commitDefaultPolicy();
        vm.warp(block.timestamp + 3 hours);
        vm.prank(operator);
        vm.expectRevert(); // PolicyExpired — timestamp is part of the error, not asserted exactly
        ledger.reserve(taskId, 100, 5812, "Sunrise Deli");
    }

    function test_Reserve_ExceedingBudgetReverts() public {
        _commitDefaultPolicy();
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PolicyLedger.BudgetExceeded.selector, taskId, 8001, 8000));
        ledger.reserve(taskId, 8001, 5812, "Sunrise Deli");
    }

    function test_ReserveFinalize_SettledWithinBudget_UpdatesSpent() public {
        _commitDefaultPolicy();
        vm.startPrank(operator);
        uint256 rid = ledger.reserve(taskId, 6140, 5812, "Sunrise Deli");
        ledger.finalize(taskId, rid, PolicyLedger.Outcome.SETTLED, 6140, "rain:txn_123");
        vm.stopPrank();

        PolicyLedger.Policy memory p = ledger.getPolicy(taskId);
        assertEq(p.spentCents, 6140);
        assertEq(p.reservedCents, 0);
    }

    function test_ReserveFinalize_Declined_ReleasesHoldWithoutSpending() public {
        _commitDefaultPolicy();
        vm.startPrank(operator);
        uint256 rid = ledger.reserve(taskId, 1200, 5732, "TechDirect");
        ledger.finalize(taskId, rid, PolicyLedger.Outcome.DECLINED, 1200, "scoped_card_mcc_not_allowed");
        vm.stopPrank();

        PolicyLedger.Policy memory p = ledger.getPolicy(taskId);
        assertEq(p.spentCents, 0);
        assertEq(p.reservedCents, 0);
    }

    function test_Finalize_Refund_DecrementsSpent_EvenAtMaxBudget() public {
        _commitDefaultPolicy();
        vm.startPrank(operator);
        uint256 rid = ledger.reserve(taskId, 8000, 5812, "Sunrise Deli");
        ledger.finalize(taskId, rid, PolicyLedger.Outcome.SETTLED, 8000, "rain:txn_full");
        assertEq(ledger.getPolicy(taskId).spentCents, 8000);

        // Refund can follow even though budget is fully spent, and does not
        // require a fresh reservation (PRD §6 rule 7: exempt from all checks).
        ledger.finalize(taskId, rid, PolicyLedger.Outcome.REFUNDED, 500, "rain:refund_partial");
        vm.stopPrank();

        assertEq(ledger.getPolicy(taskId).spentCents, 7500);
    }

    function test_Finalize_Overage_SaturatesAndEmitsBudgetOverage() public {
        _commitDefaultPolicy();
        vm.startPrank(operator);
        uint256 rid = ledger.reserve(taskId, 1000, 5812, "Sunrise Deli");

        vm.expectEmit(true, true, false, true);
        emit PolicyLedger.BudgetOverage(taskId, rid, 400);
        // Rain's 1.2x hold ceiling case: authorized $10, actually settled $8400 total overage.
        ledger.finalize(taskId, rid, PolicyLedger.Outcome.SETTLED, 8400, "rain:txn_overage");
        vm.stopPrank();

        // spentCents saturates at budgetCents (8000), never exceeds it.
        assertEq(ledger.getPolicy(taskId).spentCents, 8000);
    }

    function test_Finalize_DoubleFinalizeReverts() public {
        _commitDefaultPolicy();
        vm.startPrank(operator);
        uint256 rid = ledger.reserve(taskId, 500, 5812, "Sunrise Deli");
        ledger.finalize(taskId, rid, PolicyLedger.Outcome.SETTLED, 500, "rain:txn_1");

        vm.expectRevert(abi.encodeWithSelector(PolicyLedger.ReservationNotActive.selector, rid));
        ledger.finalize(taskId, rid, PolicyLedger.Outcome.SETTLED, 500, "rain:txn_1_again");
        vm.stopPrank();
    }

    function test_Finalize_UnknownReservationReverts() public {
        _commitDefaultPolicy();
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PolicyLedger.ReservationNotFound.selector, uint256(999)));
        ledger.finalize(taskId, 999, PolicyLedger.Outcome.SETTLED, 100, "rain:ghost");
    }

    function test_IsAllowedMcc_EmptyIsUnrestricted() public {
        vm.prank(operator);
        ledger.commitPolicy(taskId, 5000, _emptyCaps(), uint64(block.timestamp + 1 hours), "unrestricted");
        assertTrue(ledger.isAllowedMcc(taskId, 5812));
        assertTrue(ledger.isAllowedMcc(taskId, 9999));
    }

    function test_Receipt_SeqIncrementsPerTask() public {
        _commitDefaultPolicy();
        vm.startPrank(operator);
        uint256 r1 = ledger.reserve(taskId, 100, 5812, "A");
        ledger.finalize(taskId, r1, PolicyLedger.Outcome.SETTLED, 100, "first");
        uint256 r2 = ledger.reserve(taskId, 100, 5812, "B");

        vm.expectEmit(true, true, false, false);
        emit PolicyLedger.ReceiptRecorded(
            taskId, 2, PolicyLedger.Rail.CARD, PolicyLedger.Outcome.SETTLED, 0, bytes32(0), "", 0, 0, ""
        );
        ledger.finalize(taskId, r2, PolicyLedger.Outcome.SETTLED, 100, "second");
        vm.stopPrank();
    }

    // ---- v2: per-category caps -----------------------------------------

    function _commitMultiCategoryPolicy() internal {
        // $80 total, split $30 dining / $20 drinks / $15 events — leaves $15
        // of aggregate headroom uncommitted to any single category.
        PolicyLedger.CategoryCap[] memory caps = new PolicyLedger.CategoryCap[](3);
        caps[0] = PolicyLedger.CategoryCap({mcc: 5812, capCents: 3000}); // dining
        caps[1] = PolicyLedger.CategoryCap({mcc: 5813, capCents: 2000}); // drinks
        caps[2] = PolicyLedger.CategoryCap({mcc: 7922, capCents: 1500}); // events
        vm.prank(operator);
        ledger.commitPolicy(taskId, 8000, caps, uint64(block.timestamp + 4 hours), "night out");
    }

    function test_CommitPolicy_CategoryCaps_StoredAndQueryable() public {
        _commitMultiCategoryPolicy();

        (uint256 cap, bool isCapped, uint256 spent, uint256 reserved) = ledger.getCategoryCap(taskId, 5812);
        assertEq(cap, 3000);
        assertTrue(isCapped);
        assertEq(spent, 0);
        assertEq(reserved, 0);

        uint16[] memory mccs = ledger.getCategoryMccs(taskId);
        assertEq(mccs.length, 3);
        assertEq(mccs[0], 5812);
        assertEq(mccs[1], 5813);
        assertEq(mccs[2], 7922);
    }

    function test_IsAllowedMcc_NonEmptyIsWhitelist() public {
        _commitMultiCategoryPolicy();
        assertTrue(ledger.isAllowedMcc(taskId, 5812));
        assertTrue(ledger.isAllowedMcc(taskId, 5813));
        assertTrue(ledger.isAllowedMcc(taskId, 7922));
        assertFalse(ledger.isAllowedMcc(taskId, 7832)); // movies — not in this run's categories
    }

    function test_CommitPolicy_DuplicateCategoryMccReverts() public {
        PolicyLedger.CategoryCap[] memory caps = new PolicyLedger.CategoryCap[](2);
        caps[0] = PolicyLedger.CategoryCap({mcc: 5812, capCents: 3000});
        caps[1] = PolicyLedger.CategoryCap({mcc: 5812, capCents: 1000});
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PolicyLedger.DuplicateCategoryMcc.selector, taskId, uint16(5812)));
        ledger.commitPolicy(taskId, 8000, caps, uint64(block.timestamp + 1 hours), "bad policy");
    }

    function test_Reserve_WithinCategoryCap_Succeeds() public {
        _commitMultiCategoryPolicy();
        vm.prank(operator);
        uint256 rid = ledger.reserve(taskId, 2500, 5812, "Sunrise Deli");
        assertGt(rid, 0);

        (, , , uint256 reserved) = ledger.getCategoryCap(taskId, 5812);
        assertEq(reserved, 2500);
        assertEq(ledger.getPolicy(taskId).reservedCents, 2500); // aggregate tracks it too
    }

    function test_Reserve_ExceedingCategoryCap_RevertsEvenUnderAggregateBudget() public {
        _commitMultiCategoryPolicy();
        // $35 dining request: under the $80 aggregate, but over dining's $30 cap.
        vm.prank(operator);
        vm.expectRevert(
            abi.encodeWithSelector(PolicyLedger.CategoryBudgetExceeded.selector, taskId, uint16(5812), 3500, 3000)
        );
        ledger.reserve(taskId, 3500, 5812, "Fancy Bistro");
    }

    function test_Reserve_UncappedMccInPartiallyCappedPolicy_OnlyAggregateApplies() public {
        _commitMultiCategoryPolicy();
        // MCC 5814 (dessert) has no explicit cap in this run — it's still
        // gated by the aggregate $80 budget alone, same as v1's flat mode,
        // even though this policy is category-restricted overall.
        // isAllowedMcc is false for it (whitelist semantics), but reserve()
        // never checks category membership (PRD §9) — only Rain does.
        assertFalse(ledger.isAllowedMcc(taskId, 5814));

        vm.prank(operator);
        uint256 rid = ledger.reserve(taskId, 7000, 5814, "Sweet Spot");
        assertGt(rid, 0);
        assertEq(ledger.getPolicy(taskId).reservedCents, 7000);

        (, bool isCapped, , ) = ledger.getCategoryCap(taskId, 5814);
        assertFalse(isCapped);
    }

    function test_ReserveFinalize_CategorySettled_UpdatesCategoryAndAggregateSpent() public {
        _commitMultiCategoryPolicy();
        vm.startPrank(operator);
        uint256 rid = ledger.reserve(taskId, 2500, 5812, "Sunrise Deli");
        ledger.finalize(taskId, rid, PolicyLedger.Outcome.SETTLED, 2500, "rain:txn_dining");
        vm.stopPrank();

        (, , uint256 catSpent, uint256 catReserved) = ledger.getCategoryCap(taskId, 5812);
        assertEq(catSpent, 2500);
        assertEq(catReserved, 0);

        PolicyLedger.Policy memory p = ledger.getPolicy(taskId);
        assertEq(p.spentCents, 2500);
        assertEq(p.reservedCents, 0);
    }

    function test_ReserveFinalize_CategoryDeclined_ReleasesCategoryHoldWithoutSpending() public {
        _commitMultiCategoryPolicy();
        vm.startPrank(operator);
        uint256 rid = ledger.reserve(taskId, 1500, 5813, "Rooftop Bar");
        ledger.finalize(taskId, rid, PolicyLedger.Outcome.DECLINED, 1500, "scoped_card_mcc_not_allowed");
        vm.stopPrank();

        (, , uint256 catSpent, uint256 catReserved) = ledger.getCategoryCap(taskId, 5813);
        assertEq(catSpent, 0);
        assertEq(catReserved, 0);
    }

    function test_Finalize_CategoryOverage_SaturatesAndEmitsCategoryBudgetOverage() public {
        _commitMultiCategoryPolicy();
        vm.startPrank(operator);
        // Reserve $10 in drinks (cap $20) then settle at $24 — a Rain 1.2x
        // hold-ceiling-style overage that blows past the category cap while
        // staying well within the $80 aggregate.
        uint256 rid = ledger.reserve(taskId, 1000, 5813, "Rooftop Bar");

        vm.expectEmit(true, true, false, true);
        emit PolicyLedger.CategoryBudgetOverage(taskId, rid, 5813, 400);
        ledger.finalize(taskId, rid, PolicyLedger.Outcome.SETTLED, 2400, "rain:txn_overage");
        vm.stopPrank();

        (, , uint256 catSpent, ) = ledger.getCategoryCap(taskId, 5813);
        assertEq(catSpent, 2000); // saturates at drinks' $20 cap
        assertEq(ledger.getPolicy(taskId).spentCents, 2400); // aggregate has room, records the real amount
    }

    function test_Finalize_CategoryRefund_DecrementsCategoryAndAggregateSpent() public {
        _commitMultiCategoryPolicy();
        vm.startPrank(operator);
        uint256 rid = ledger.reserve(taskId, 3000, 5812, "Sunrise Deli");
        ledger.finalize(taskId, rid, PolicyLedger.Outcome.SETTLED, 3000, "rain:txn_full");
        ledger.finalize(taskId, rid, PolicyLedger.Outcome.REFUNDED, 500, "rain:refund_partial");
        vm.stopPrank();

        (, , uint256 catSpent, ) = ledger.getCategoryCap(taskId, 5812);
        assertEq(catSpent, 2500);
        assertEq(ledger.getPolicy(taskId).spentCents, 2500);
    }

    function test_Reserve_CategoryCapExhausted_ThenAnotherCategoryStillAvailable() public {
        _commitMultiCategoryPolicy();
        vm.startPrank(operator);
        uint256 rid = ledger.reserve(taskId, 3000, 5812, "Sunrise Deli"); // exhausts dining's $30 cap
        ledger.finalize(taskId, rid, PolicyLedger.Outcome.SETTLED, 3000, "rain:txn_dining");

        vm.expectRevert(
            abi.encodeWithSelector(PolicyLedger.CategoryBudgetExceeded.selector, taskId, uint16(5812), 100, 0)
        );
        ledger.reserve(taskId, 100, 5812, "Second Lunch");

        // Drinks (a different category) is untouched by dining's exhaustion.
        uint256 rid2 = ledger.reserve(taskId, 2000, 5813, "Rooftop Bar");
        assertGt(rid2, 0);
        vm.stopPrank();
    }
}
