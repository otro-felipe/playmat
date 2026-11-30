package mage.cards.h;

import mage.abilities.Ability;
import mage.abilities.common.ActivateAsSorceryActivatedAbility;
import mage.abilities.costs.Cost;
import mage.abilities.costs.CostAdjuster;
import mage.abilities.costs.CostImpl;
import mage.abilities.costs.common.TapSourceCost;
import mage.abilities.costs.mana.GenericManaCost;
import mage.abilities.effects.common.DrawCardSourceControllerEffect;
import mage.cards.CardImpl;
import mage.cards.CardSetInfo;
import mage.constants.CardType;
import mage.constants.Outcome;
import mage.constants.SubType;
import mage.filter.common.FilterControlledCreaturePermanent;
import mage.filter.predicate.permanent.TappedPredicate;
import mage.game.Game;
import mage.game.permanent.Permanent;
import mage.players.Player;
import mage.target.TargetPermanent;
import mage.util.CardUtil;

import java.util.HashSet;
import java.util.Set;
import java.util.UUID;

/**
 * @author Thoughtseize
 */
public final class HeirloomEpic extends CardImpl {

    public HeirloomEpic(UUID ownerId, CardSetInfo setInfo) {
        super(ownerId, setInfo, new CardType[]{CardType.ARTIFACT}, "{1}");

        this.subtype.add(SubType.BOOK);

        // {4}, {T}: Draw a card. For each mana in this ability's activation cost, you may tap an untapped creature you control rather than pay that mana. Activate only as a sorcery.
        Ability ability = new ActivateAsSorceryActivatedAbility(new DrawCardSourceControllerEffect(1), new GenericManaCost(4));
        ability.addCost(new TapSourceCost());
        ability.setCostAdjuster(HeirloomEpicAdjuster.instance);
        ability.addEffect(new mage.abilities.effects.common.InfoEffect(
                "For each mana in this ability's activation cost, you may tap an untapped creature you control rather than pay that mana"));
        this.addAbility(ability);
    }

    private HeirloomEpic(final HeirloomEpic card) {
        super(card);
    }

    @Override
    public HeirloomEpic copy() {
        return new HeirloomEpic(this);
    }
}

enum HeirloomEpicAdjuster implements CostAdjuster {
    instance;

    static final FilterControlledCreaturePermanent filter = new FilterControlledCreaturePermanent("untapped creatures you control");

    static {
        filter.add(TappedPredicate.UNTAPPED);
    }

    @Override
    public void prepareCost(Ability ability, Game game) {
        if (game.inCheckPlayableState() || findCost(ability) != null) {
            return;
        }
        Player controller = game.getPlayer(ability.getControllerId());
        int generic = ability.getManaCostsToPay().getMana().getGeneric();
        if (controller == null || generic < 1) {
            return;
        }
        TargetPermanent target = new TargetPermanent(0, generic, filter);
        target.withNotTarget(true);
        target.withChooseHint("to tap instead of paying {1} each");
        if (!target.canChoose(controller.getId(), ability, game)) {
            return;
        }
        controller.choose(Outcome.Tap, target, ability, game);
        Set<UUID> chosen = new HashSet<>(target.getTargets());
        chosen.remove(ability.getSourceId());
        if (!chosen.isEmpty()) {
            ability.addCost(new HeirloomEpicTapCost(chosen));
        }
    }

    @Override
    public void reduceCost(Ability ability, Game game) {
        int amount;
        if (game.inCheckPlayableState()) {
            amount = game.getBattlefield().count(filter, ability.getControllerId(), ability, game);
        } else {
            HeirloomEpicTapCost cost = findCost(ability);
            amount = cost == null ? 0 : cost.size();
        }
        if (amount > 0) {
            CardUtil.reduceCost(ability, Math.min(amount, 4));
        }
    }

    private static HeirloomEpicTapCost findCost(Ability ability) {
        for (Cost cost : ability.getCosts()) {
            if (cost instanceof HeirloomEpicTapCost) {
                return (HeirloomEpicTapCost) cost;
            }
        }
        return null;
    }
}

class HeirloomEpicTapCost extends CostImpl {

    private final Set<UUID> creatures;

    HeirloomEpicTapCost(Set<UUID> creatures) {
        this.creatures = new HashSet<>(creatures);
        this.text = "tap " + creatures.size() + " untapped creature" + (creatures.size() == 1 ? "" : "s") + " you control";
    }

    private HeirloomEpicTapCost(final HeirloomEpicTapCost cost) {
        super(cost);
        this.creatures = new HashSet<>(cost.creatures);
    }

    int size() {
        return creatures.size();
    }

    @Override
    public boolean canPay(Ability ability, Ability source, UUID controllerId, Game game) {
        for (UUID id : creatures) {
            Permanent permanent = game.getPermanent(id);
            if (permanent == null || permanent.isTapped() || !permanent.isControlledBy(controllerId)) {
                return false;
            }
        }
        return true;
    }

    @Override
    public boolean pay(Ability ability, Game game, Ability source, UUID controllerId, boolean noMana, Cost costToPay) {
        if (!canPay(ability, source, controllerId, game)) {
            return false;
        }
        for (UUID id : creatures) {
            Permanent permanent = game.getPermanent(id);
            if (permanent != null) {
                permanent.tap(source, game);
            }
        }
        paid = true;
        return true;
    }

    @Override
    public HeirloomEpicTapCost copy() {
        return new HeirloomEpicTapCost(this);
    }
}
