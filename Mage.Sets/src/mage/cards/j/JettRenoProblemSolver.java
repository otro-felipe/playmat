package mage.cards.j;

import mage.MageInt;
import mage.abilities.Ability;
import mage.abilities.common.BecomesTappedSourceTriggeredAbility;
import mage.abilities.common.FaceADilemmaTriggeredAbility;
import mage.abilities.effects.OneShotEffect;
import mage.abilities.effects.common.counter.AddCountersSourceEffect;
import mage.cards.CardImpl;
import mage.cards.CardSetInfo;
import mage.constants.CardType;
import mage.constants.Outcome;
import mage.constants.SubType;
import mage.constants.SuperType;
import mage.counters.CounterType;
import mage.game.Game;
import mage.game.permanent.Permanent;
import mage.players.Player;

import java.util.UUID;

/**
 * @author Thoughtseize
 */
public final class JettRenoProblemSolver extends CardImpl {

    public JettRenoProblemSolver(UUID ownerId, CardSetInfo setInfo) {
        super(ownerId, setInfo, new CardType[]{CardType.CREATURE}, "{1}{U}");

        this.supertype.add(SuperType.LEGENDARY);
        this.subtype.add(SubType.HUMAN);
        this.subtype.add(SubType.ARTIFICER);
        this.power = new MageInt(1);
        this.toughness = new MageInt(2);

        // Whenever Jett Reno becomes tapped, surveil 1. If her power is 4 or greater, instead draw a card.
        this.addAbility(new BecomesTappedSourceTriggeredAbility(new JettRenoProblemSolverEffect()));

        // Whenever you face a dilemma, put a +1/+1 counter on Jett Reno.
        this.addAbility(new FaceADilemmaTriggeredAbility(new AddCountersSourceEffect(CounterType.P1P1.createInstance())));
    }

    private JettRenoProblemSolver(final JettRenoProblemSolver card) {
        super(card);
    }

    @Override
    public JettRenoProblemSolver copy() {
        return new JettRenoProblemSolver(this);
    }
}

class JettRenoProblemSolverEffect extends OneShotEffect {

    JettRenoProblemSolverEffect() {
        super(Outcome.DrawCard);
        staticText = "surveil 1. If her power is 4 or greater, instead draw a card";
    }

    private JettRenoProblemSolverEffect(final JettRenoProblemSolverEffect effect) {
        super(effect);
    }

    @Override
    public JettRenoProblemSolverEffect copy() {
        return new JettRenoProblemSolverEffect(this);
    }

    @Override
    public boolean apply(Game game, Ability source) {
        Player controller = game.getPlayer(source.getControllerId());
        if (controller == null) {
            return false;
        }
        Permanent jett = source.getSourcePermanentOrLKI(game);
        if (jett != null && jett.getPower().getValue() >= 4) {
            return controller.drawCards(1, source, game) > 0;
        }
        return controller.surveil(1, source, game);
    }
}
